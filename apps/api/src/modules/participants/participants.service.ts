import { BadRequestException, ForbiddenException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { InjectDataSource, InjectRepository } from "@nestjs/typeorm";
import { DataSource, IsNull, Repository } from "typeorm";
import { isPastTrip, type ParticipantStatus } from "@biketrips/domain";
import { isUUID } from "class-validator";

import { TripParticipantEntity } from "../../infrastructure/database/entities/trip-participant.entity.js";
import { TripEntity } from "../../infrastructure/database/entities/trip.entity.js";
import { WaitlistEntryEntity } from "../../infrastructure/database/entities/waitlist-entry.entity.js";
import { UserEntity } from "../../infrastructure/database/entities/user.entity.js";
import { NotificationsService } from "../notifications/notifications.service.js";
import {
  OrganizerAccessService,
  type OrganizerAccessActor,
} from "../organizers/organizer-access.service.js";
import type { CreateParticipantDto } from "./dto/participant.dto.js";
import { decideRegistrationStatus } from "./registration-policy.js";

@Injectable()
export class ParticipantsService {
  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
    @InjectRepository(TripEntity)
    private readonly tripsRepository: Repository<TripEntity>,
    @InjectRepository(TripParticipantEntity)
    private readonly participantsRepository: Repository<TripParticipantEntity>,
    @InjectRepository(WaitlistEntryEntity)
    private readonly waitlistRepository: Repository<WaitlistEntryEntity>,
    @Inject(NotificationsService)
    private readonly notificationsService: NotificationsService,
    @Inject(OrganizerAccessService)
    private readonly organizerAccessService: OrganizerAccessService,
  ) {}

  async listForTrip(
    tripId: string,
    actor: OrganizerAccessActor,
  ): Promise<TripParticipantEntity[]> {
    const trip = await this.getTrip(tripId);
    if (!(await this.organizerAccessService.getTripAccess(trip, actor)).canViewPrivate) {
      throw new ForbiddenException("You do not have access to view participants");
    }
    return this.participantsRepository.find({
      where: { tripId },
      relations: { user: { telegramAccounts: true } },
      order: { createdAt: "ASC" },
    });
  }

  async joinTrip(tripId: string, dto: CreateParticipantDto): Promise<TripParticipantEntity> {
    if (!isUUID(tripId)) {
      throw new NotFoundException("Trip not found");
    }

    const { savedParticipant, waitlistPosition } = await this.dataSource.transaction(async (manager) => {
      let user = await manager.findOne(UserEntity, { where: { id: dto.userId } });
      if (!user) {
        user = await manager.save(
          manager.create(UserEntity, {
            id: dto.userId,
            name: dto.name,
            email: null,
            avatarUrl: null,
            role: "user",
            phoneNumber: null,
            phoneVerifiedAt: null,
          }),
        );
      }

      const trip = await manager.findOne(TripEntity, {
        where: { id: tripId },
        lock: { mode: "pessimistic_write" },
      });

      if (!trip) {
        throw new NotFoundException("Trip not found");
      }

      if (trip.status !== "published" || isPastTrip(trip)) {
        throw new BadRequestException("Trip is not open for registration");
      }

      if (trip.source !== "native") {
        throw new BadRequestException("Запись на эту поездку ведётся у организатора");
      }

      const existing = await manager.findOne(TripParticipantEntity, {
        where: { tripId, userId: dto.userId },
      });

      if (existing && existing.status !== "cancelled") {
        throw new BadRequestException("User is already registered for this trip");
      }

      if (existing) {
        await manager.delete(WaitlistEntryEntity, { tripId, userId: dto.userId });
      }

      const confirmedParticipants = await manager.count(TripParticipantEntity, {
        where: { tripId, status: "confirmed" },
      });
      const status = decideRegistrationStatus({
        confirmedParticipants,
        capacity: trip.maxParticipants,
        registrationMode: trip.registrationMode,
      });
      const participant = manager.create(TripParticipantEntity, {
        id: existing?.id,
        tripId,
        userId: dto.userId,
        name: dto.name,
        // Contacts are read from the user's profile; these legacy columns stay empty.
        telegramUsername: null,
        phone: null,
        comment: dto.comment ?? null,
        status,
      });
      const savedParticipant = await manager.save(participant);
      let waitlistPosition: number | null = null;

      if (status === "waitlisted") {
        waitlistPosition = (await manager.count(WaitlistEntryEntity, { where: { tripId } })) + 1;
        await manager.save(
          manager.create(WaitlistEntryEntity, {
            tripId,
            userId: dto.userId,
            position: waitlistPosition,
          })
        );
      }

      return { savedParticipant, waitlistPosition };
    });

    await this.safelyNotify(() =>
      this.notifyAboutJoin(tripId, savedParticipant, waitlistPosition),
    );

    return savedParticipant;
  }

  private async notifyAboutJoin(
    tripId: string,
    participant: TripParticipantEntity,
    waitlistPosition: number | null,
  ): Promise<void> {
    const trip = await this.tripsRepository.findOne({
      where: { id: tripId },
      relations: { city: true },
    });
    if (!trip) return;

    const managerUserIds = await this.organizerAccessService.listTripManagerUserIds(trip);
    if (managerUserIds.includes(participant.userId)) return;

    await this.notificationsService.enqueueRegistration(trip, participant, waitlistPosition);
    await this.notificationsService.enqueueParticipantJoined(trip, participant);
  }

  async getForUser(
    tripId: string,
    userId: string,
  ): Promise<TripParticipantEntity | null> {
    if (!isUUID(tripId)) {
      return null;
    }

    return this.participantsRepository.findOne({
      where: { tripId, userId },
    });
  }

  async cancelForUser(tripId: string, userId: string): Promise<TripParticipantEntity> {
    if (!isUUID(tripId)) {
      throw new NotFoundException("Active registration not found");
    }

    const participant = await this.getForUser(tripId, userId);

    if (!participant || participant.status === "cancelled") {
      throw new NotFoundException("Active registration not found");
    }

    if (isPastTrip(await this.getTrip(tripId))) throw new BadRequestException("Поездка уже прошла");
    const previousStatus = participant.status;
    participant.status = "cancelled";
    const savedParticipant = await this.participantsRepository.save(participant);

    await this.waitlistRepository.delete({ tripId, userId });
    if (previousStatus === "confirmed") {
      await this.promoteNextWaitlistParticipant(tripId);
    }

    return savedParticipant;
  }

  async updateStatus(
    tripId: string,
    participantId: string,
    status: ParticipantStatus,
    actor: OrganizerAccessActor,
  ): Promise<TripParticipantEntity> {
    await this.organizerAccessService.assertCanManageTrip(await this.getTrip(tripId), actor);
    const participant = await this.participantsRepository.findOne({
      where: { id: participantId, tripId },
      relations: { trip: { city: true }, user: { telegramAccounts: true } },
    });

    if (!participant) {
      throw new NotFoundException("Participant not found");
    }

    const previousStatus = participant.status;

    if (status === "confirmed" && previousStatus !== "confirmed") {
      const capacity = participant.trip?.maxParticipants ?? null;
      const confirmedParticipants = await this.participantsRepository.count({
        where: { tripId, status: "confirmed" },
      });

      if (capacity !== null && confirmedParticipants >= capacity) {
        throw new BadRequestException("Trip has no free places");
      }
    }

    participant.status = status;
    const savedParticipant = await this.participantsRepository.save(participant);

    if (previousStatus === "waitlisted" && status !== "waitlisted") {
      await this.waitlistRepository.delete({ tripId, userId: participant.userId });
    }

    if (status === "cancelled" && previousStatus === "confirmed") {
      await this.promoteNextWaitlistParticipant(tripId);
    }

    if (participant.trip && status !== previousStatus) {
      if (status === "confirmed") {
        await this.safelyNotify(() =>
          this.notificationsService.enqueueRegistrationDecision(
            participant.trip!,
            savedParticipant,
            "approved",
          ),
        );
      } else if (status === "cancelled") {
        await this.safelyNotify(() =>
          this.notificationsService.enqueueRegistrationDecision(
            participant.trip!,
            savedParticipant,
            "declined",
          ),
        );
      }
    }

    return savedParticipant;
  }

  private async safelyNotify(action: () => Promise<void>): Promise<void> {
    try {
      await action();
    } catch {
      // A notification failure must not undo registration or participant status changes.
    }
  }

  private async getTrip(tripId: string): Promise<TripEntity> {
    const trip = await this.tripsRepository.findOne({ where: { id: tripId } });
    if (!trip) throw new NotFoundException("Trip not found");
    return trip;
  }

  private async promoteNextWaitlistParticipant(tripId: string): Promise<void> {
    const trip = await this.tripsRepository.findOne({ where: { id: tripId }, relations: { city: true } });

    if (!trip) {
      return;
    }

    const confirmedParticipants = await this.participantsRepository.count({
      where: { tripId, status: "confirmed" },
    });

    if (trip.maxParticipants !== null && confirmedParticipants >= trip.maxParticipants) {
      return;
    }

    const waitlistEntry = await this.waitlistRepository.findOne({
      where: { tripId, promotedAt: IsNull() },
      order: { position: "ASC" },
    });

    if (!waitlistEntry) {
      return;
    }

    await this.participantsRepository.update(
      { tripId, userId: waitlistEntry.userId },
      { status: "confirmed" }
    );
    waitlistEntry.promotedAt = new Date();
    await this.waitlistRepository.save(waitlistEntry);
    await this.safelyNotify(() =>
      this.notificationsService.enqueueParticipantPromoted(waitlistEntry, trip),
    );
  }
}
