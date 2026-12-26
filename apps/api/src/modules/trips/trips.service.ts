import { ImportedPostEntity } from "../../infrastructure/database/entities/imported-post.entity.js";
import { mkdir, readdir, readFile, rename, rm, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, Optional } from "@nestjs/common";
import { InjectDataSource, InjectRepository } from "@nestjs/typeorm";
import sharp from "sharp";
import { DataSource, In, Not, Repository, type EntityManager, type FindOptionsOrder, type FindOptionsRelations, type SelectQueryBuilder } from "typeorm";
import {
  isPastTrip,
  slugifyTripTitle,
  type DifficultyLevel,
  type TripStatus,
  type UnpavedSurfaceDetail,
} from "@biketrips/domain";

import { TripEntity } from "../../infrastructure/database/entities/trip.entity.js";
import { TripLeaderEntity } from "../../infrastructure/database/entities/trip-leader.entity.js";
import { TripUpdateEntity } from "../../infrastructure/database/entities/trip-update.entity.js";
import { OrganizerMembershipEntity } from "../../infrastructure/database/entities/organizer-membership.entity.js";
import { OrganizerEntity } from "../../infrastructure/database/entities/organizer.entity.js";
import { UserEntity } from "../../infrastructure/database/entities/user.entity.js";
import { CityEntity } from "../../infrastructure/database/entities/city.entity.js";
import { RouteFileEntity } from "../../infrastructure/database/entities/route-file.entity.js";
import {
  snapshotTripKeyFields,
  type TripKeySnapshot,
} from "../notifications/trip-key-changes.js";
import { AuditService } from "../audit/audit.service.js";
import { NotificationsService } from "../notifications/notifications.service.js";
import {
  OrganizerAccessService,
  type TripAccess,
} from "../organizers/organizer-access.service.js";
import type { CreateTripDto, TripFiltersDto, UpdateTripDto } from "./dto/trip.dto.js";
import { transferClubImports } from "../organizers/club-import-transfer.js";
import { compareImportGroups } from "./import-field-groups.js";
import { normalizeRouteFileName } from "./route-file-names.js";

const maxRouteGpxBytes = 1_000_000;
const maxCoverImageBytes = 5_000_000;
const coverImageWidth = 1600;
// Link previews (Telegram, VK, WhatsApp) don't all render WebP, so og:image gets a JPEG copy.
const previewImageWidth = 1200;
// Trips have no end time, so it is estimated from distance and average pace
// (20 km/h when unknown, as in the web filters) plus a buffer for stops.
// Imported trips may have no distance; they are treated as a 30 km ride.
const defaultPaceKmh = 20;
const defaultDistanceKm = 30;
const finishBufferHours = 2;
const estimatedTripEndSql =
  `start_at + ((COALESCE(distance_km, ${defaultDistanceKm})::float8 / ((COALESCE(pace_min, ${defaultPaceKmh}) + ` +
  `COALESCE(pace_max, ${defaultPaceKmh})) / 2.0)) + ${finishBufferHours}) * interval '1 hour'`;
// Everything a trip card shows: organizer, participants with contacts, waitlist, updates and route.
const tripDetailRelations: FindOptionsRelations<TripEntity> = {
  city: true,
  organizer: { user: true },
  importedOrganizer: { user: true },
  leaders: { personOrganizer: { user: true } },
  participants: { user: { telegramAccounts: true } },
  waitlistEntries: { user: true },
  updates: true,
  routeFiles: true,
  importedPosts: true,
  importSource: true,
};
const tripDetailRelationOrder: FindOptionsOrder<TripEntity> = {
  participants: { createdAt: "ASC" },
  updates: { createdAt: "DESC" },
  waitlistEntries: { position: "ASC" },
};

function isPublicTrip(trip: TripEntity): boolean {
  return trip.status === "published" || (trip.status === "finished" && trip.moderationStatus === "approved");
}

function isTripUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

const routeFilesDirectory =
  process.env.ROUTE_FILES_DIR ?? path.join(process.cwd(), "storage", "route-files");
const coverImagesDirectory =
  process.env.COVER_IMAGES_DIR ?? path.join(process.cwd(), "storage", "cover-images");

export interface UploadedFile {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

export type UploadedRouteFile = UploadedFile;
export type UploadedCoverImage = UploadedFile;

export interface RouteFileDownload {
  fileName: string;
  contentType: string;
  content: Buffer;
}

export interface CoverImageDownload {
  contentType: string;
  content: Buffer;
}

export type CoverImageFormat = "jpeg";

export interface TripActor {
  id: string;
  name?: string;
  role: "user" | "admin";
  phone?: string;
  phoneVerified?: boolean;
}

export interface TripWithAccess {
  trip: TripEntity;
  access: TripAccess;
}

/** What the Telegram importer extracted from a post, in trip entity terms. */
export interface ImportedTripFields {
  title: string;
  description: string;
  startAt: Date;
  startLocationName: string;
  startLat: number | null;
  startLng: number | null;
  distanceKm: number | null;
  paceMin: number | null;
  paceMax: number | null;
  difficulty: DifficultyLevel | null;
  asphaltPercent: number | null;
  unpavedPercent: number | null;
  unpavedSurfaceDetails: UnpavedSurfaceDetail[];
  routeDescription: string | null;
  equipmentRequirements: string | null;
  rules: string | null;
  sourceUrl: string;
  externalRegistrationUrl: string;
}

export interface ImportedTripTarget {
  importSourceId: string;
  /** An imported trip always has an organizer; unconfirmed attribution is a status, not a null. */
  organizerId: string;
  importedOrganizerId: string;
  cityId: string;
  moderationComment: string | null;
  leaders?: { personOrganizerId: string; isPrimary: boolean }[];
}

export type ImportedTripUpdateResult = "updated" | "revision" | "unchanged" | "ignored" | "locked";

const importedFieldLabels: Partial<Record<keyof TripEntity, string>> = {
  title: "название",
  description: "описание",
  startAt: "дата и время",
  startLocationName: "место старта",
  startLat: "координаты",
  startLng: "координаты",
  distanceKm: "дистанция",
  paceMin: "темп",
  paceMax: "темп",
  difficulty: "сложность",
  asphaltPercent: "покрытие",
  unpavedPercent: "покрытие",
  unpavedSurfaceDetails: "типы грунта",
  routeDescription: "маршрут",
  equipmentRequirements: "снаряжение",
  rules: "правила",
  sourceUrl: "ссылка на пост",
  externalRegistrationUrl: "ссылка на запись",
};

const moderatedTextFields = [
  "title",
  "description",
  "startLocationName",
  "routeDescription",
  "equipmentRequirements",
  "rules",
  "coverImage",
] as const;

@Injectable()
export class TripsService {
  constructor(
    @InjectRepository(TripEntity)
    private readonly tripsRepository: Repository<TripEntity>,
    @InjectRepository(TripUpdateEntity)
    private readonly tripUpdatesRepository: Repository<TripUpdateEntity>,
    @InjectRepository(OrganizerEntity)
    private readonly organizersRepository: Repository<OrganizerEntity>,
    @InjectRepository(UserEntity)
    private readonly usersRepository: Repository<UserEntity>,
    @InjectRepository(CityEntity)
    private readonly citiesRepository: Repository<CityEntity>,
    @InjectRepository(RouteFileEntity)
    private readonly routeFilesRepository: Repository<RouteFileEntity>,
    @Inject(NotificationsService)
    private readonly notificationsService: NotificationsService,
    @Inject(OrganizerAccessService)
    private readonly organizerAccessService: OrganizerAccessService,
    @Optional()
    @InjectDataSource()
    private readonly dataSource?: DataSource,
  ) {}

  async list(filters: TripFiltersDto): Promise<TripEntity[]> {
    const query = this.tripsRepository
      .createQueryBuilder("trip")
      .leftJoinAndSelect("trip.city", "city")
      .leftJoinAndSelect("trip.organizer", "organizer")
      .leftJoinAndSelect("organizer.user", "organizerUser")
      .leftJoinAndSelect("trip.participants", "participants")
      .orderBy("trip.startAt", "ASC");

    return this.applyPublicFeedFilters(query, filters).getMany();
  }

  /** The public feed with full trip details and batch-computed viewer capabilities. */
  async listFeed(filters: TripFiltersDto, actor: TripActor | null): Promise<TripWithAccess[]> {
    const query = this.tripsRepository
      .createQueryBuilder("trip")
      .select("trip.id", "id")
      .innerJoin("trip.city", "city");
    const rows = await this.applyPublicFeedFilters(query, filters).getRawMany<{ id: string }>();
    if (rows.length === 0) return [];

    const trips = await this.tripsRepository.find({
      where: { id: In(rows.map((row) => row.id)) },
      relations: tripDetailRelations,
      order: { startAt: "ASC", ...tripDetailRelationOrder },
    });
    return this.withAccess(trips, actor);
  }

  private applyPublicFeedFilters<TQuery extends SelectQueryBuilder<TripEntity>>(
    query: TQuery,
    filters: TripFiltersDto,
  ): TQuery {
    query.andWhere("trip.status = :status", { status: "published" });

    if (filters.city) {
      query.andWhere("city.slug = :city", { city: filters.city });
    }

    if (filters.difficulty) {
      query.andWhere("trip.difficulty = :difficulty", { difficulty: filters.difficulty });
    }

    // The public feed only shows upcoming trips, even when dateFrom points to the past.
    const now = new Date();
    const requestedFrom = filters.dateFrom ? new Date(filters.dateFrom) : null;
    const dateFrom = requestedFrom && requestedFrom > now ? requestedFrom : now;
    query.andWhere("trip.startAt >= :dateFrom", { dateFrom });

    if (filters.dateTo) {
      query.andWhere("trip.startAt <= :dateTo", { dateTo: filters.dateTo });
    }

    return query;
  }

  async finishElapsedTrips(now = new Date()): Promise<number> {
    const result = await this.tripsRepository
      .createQueryBuilder()
      .update(TripEntity)
      .set({ status: "finished" })
      .where("status = :status", { status: "published" })
      .andWhere(`${estimatedTripEndSql} < :now`, { now })
      .execute();
    return result.affected ?? 0;
  }

  /** Trips the actor manages or has an active (not cancelled) participation in. */
  async listMine(actor: TripActor): Promise<TripWithAccess[]> {
    const [memberships, leaderTripIds] = await Promise.all([
      this.organizerAccessService.listActiveMemberships(actor.id),
      this.organizerAccessService.listManagingLeaderTripIds(actor.id),
    ]);
    const managerOrganizerIds = memberships
      .filter((membership) => membership.role === "owner" || membership.role === "admin")
      .map((membership) => membership.organizerId);
    const tripOrganizerIds = memberships
      .filter((membership) => membership.role === "trip_organizer")
      .map((membership) => membership.organizerId);
    const organizerManagedSql =
      "(trip.managementMode = 'organizer' OR (trip.managementMode IS NULL AND trip.source = 'native'))";
    const query = this.tripsRepository
      .createQueryBuilder("trip")
      .select("trip.id", "id")
      .where(
        `EXISTS (
          SELECT 1 FROM trip_participants participant
          WHERE participant.trip_id = trip.id
            AND participant.user_id = :actorId
            AND participant.status <> 'cancelled'
        )`,
        { actorId: actor.id },
      );

    if (managerOrganizerIds.length > 0) {
      query.orWhere(`trip.organizerId IN (:...managerOrganizerIds) AND ${organizerManagedSql}`, {
        managerOrganizerIds,
      });
    }
    if (tripOrganizerIds.length > 0) {
      query.orWhere(
        `trip.organizerId IN (:...tripOrganizerIds) AND trip.createdByUserId = :actorId AND ${organizerManagedSql}`,
        { tripOrganizerIds },
      );
    }
    if (leaderTripIds.length > 0) {
      query.orWhere(`trip.id IN (:...leaderTripIds) AND ${organizerManagedSql}`, { leaderTripIds });
    }

    const rows = await query.getRawMany<{ id: string }>();
    if (rows.length === 0) return [];
    const trips = await this.tripsRepository.find({
      where: { id: In(rows.map((row) => row.id)) },
      relations: tripDetailRelations,
      order: { startAt: "ASC", ...tripDetailRelationOrder },
    });
    return this.withAccess(trips, actor);
  }

  private async withAccess(
    trips: TripEntity[],
    actor: TripActor | null,
  ): Promise<TripWithAccess[]> {
    const accessByTrip = await this.organizerAccessService.getTripAccessMany(trips, actor);
    return trips.map((trip) => ({
      trip,
      access: accessByTrip.get(trip.id)!,
    }));
  }

  async listModerationQueue(): Promise<TripEntity[]> {
    return this.tripsRepository
      .createQueryBuilder("trip")
      .leftJoinAndSelect("trip.city", "city")
      .leftJoinAndSelect("trip.organizer", "organizer")
      .leftJoinAndSelect("organizer.user", "organizerUser")
      .leftJoinAndSelect("trip.importedOrganizer", "importedOrganizer")
      .leftJoinAndSelect("importedOrganizer.user", "importedOrganizerUser")
      .leftJoinAndSelect("trip.importSource", "importSource")
      .leftJoinAndSelect("trip.importedPosts", "importedPosts")
      .leftJoinAndSelect("trip.leaders", "leaders")
      .leftJoinAndSelect("leaders.personOrganizer", "leaderOrganizer")
      .leftJoinAndSelect("leaderOrganizer.user", "leaderOrganizerUser")
      .leftJoinAndSelect("trip.participants", "participants")
      .leftJoinAndSelect("participants.user", "participantUser")
      .leftJoinAndSelect("participantUser.telegramAccounts", "participantTelegramAccounts")
      .leftJoinAndSelect("trip.routeFiles", "routeFiles")
      .where("trip.moderationStatus = :status", { status: "pending_review" })
      .andWhere("trip.startAt > :now AND trip.status <> 'finished'", { now: new Date() })
      .orderBy("trip.submittedForReviewAt", "ASC", "NULLS LAST")
      .getMany();
  }

  async getBySlugOrId(slugOrId: string): Promise<TripEntity> {
    const isUuid = isTripUuid(slugOrId);
    const trip = await this.tripsRepository.findOne({
      where: isUuid ? { id: slugOrId } : { publicSlug: slugOrId },
      relations: tripDetailRelations,
      order: tripDetailRelationOrder,
    });

    if (!trip) {
      throw new NotFoundException("Trip not found");
    }

    return trip;
  }

  async getVisibleBySlugOrId(slugOrId: string, actor: TripActor | null): Promise<{
    trip: TripEntity;
    includePendingRevision: boolean;
    access: TripAccess;
  }> {
    const trip = await this.getBySlugOrId(slugOrId);
    const access = await this.organizerAccessService.getTripAccess(trip, actor);

    if (!isPublicTrip(trip) && !access.canViewPrivate) {
      throw new NotFoundException("Trip not found");
    }

    return {
      trip,
      includePendingRevision: Boolean(access.canViewPrivate && trip.pendingRevision),
      access: {
        ...access,
        canTakeOver: !isPastTrip(trip) && (access.isPlatformAdmin || access.membershipRole === "owner" || access.membershipRole === "admin")
          && this.hasConfirmedRecipient(trip)
          && await this.tripsRepository.manager.existsBy(OrganizerMembershipEntity, {
            organizerId: trip.organizerId!, role: "owner", status: "active",
          }),
      },
    };
  }

  /** Loads a trip whose participants the actor may see and manage. */
  async getManagedTrip(id: string, actor: TripActor): Promise<TripEntity> {
    const trip = await this.getBySlugOrId(id);
    await this.organizerAccessService.assertCanManageTrip(trip, actor);
    return trip;
  }

  async create(
    dto: CreateTripDto,
    actor: {
      id: string;
      name?: string;
      role: "user" | "admin";
      phone?: string;
      phoneVerified: boolean;
    },
  ): Promise<TripEntity> {
    this.validateStartAtInFuture(dto.startAt);
    this.validateSurfaceComposition(dto.asphaltPercent, dto.unpavedPercent);
    const cityExists = await this.citiesRepository.existsBy({ id: dto.cityId });
    if (!cityExists) {
      throw new BadRequestException("Unknown city");
    }
    const organizer = dto.organizerId
      ? await this.organizersRepository.findOne({ where: { id: dto.organizerId } })
      : await this.getOrCreateOrganizer(actor);
    if (!organizer) throw new NotFoundException("Organizer not found");
    await this.organizerAccessService.assertCanCreateTrip(actor, organizer);

    const bypassesModeration = actor.role === "admin";
    const trip = this.tripsRepository.create({
      ...this.mapWritableFields(dto),
      organizerId: organizer.id,
      createdByUserId: actor.id,
      managementMode: "organizer",
      status: bypassesModeration ? "published" : "draft",
      moderationStatus: bypassesModeration ? "approved" : "draft",
      moderatedAt: bypassesModeration ? new Date() : null,
      moderatedByUserId: bypassesModeration ? actor.id : null,
      publicSlug: await this.createUniqueSlug(dto.title),
    });

    const savedTrip = await this.saveTripWithAudit(trip, actor, "trip.created");
    return this.getBySlugOrId(savedTrip.id);
  }

  async createWithRouteFile(
    dto: CreateTripDto,
    routeFile: UploadedRouteFile | undefined,
    coverImage: UploadedCoverImage | undefined,
    actor: {
      id: string;
      name?: string;
      role: "user" | "admin";
      phone?: string;
      phoneVerified: boolean;
    },
  ): Promise<TripEntity> {
    if (routeFile) this.validateUploadedRouteFile(routeFile);
    if (coverImage) this.validateUploadedCoverImage(coverImage);
    const savedTrip = await this.create(dto, actor);
    if (routeFile) {
      await this.replaceRouteFile(savedTrip.id, routeFile);
    }
    if (coverImage) {
      await this.replaceCoverImage(savedTrip.id, coverImage);
    }

    return this.getBySlugOrId(savedTrip.id);
  }

  private async lockImportedVersion(manager: EntityManager, trip: TripEntity) {
    if (trip.source !== "telegram_import" || !trip.id || !trip.updatedAt) return;
    const current = await manager.findOne(TripEntity, {
      where: { id: trip.id }, lock: { mode: "pessimistic_write" },
    });
    if (!current || current.updatedAt.getTime() !== trip.updatedAt.getTime()) {
      throw new ConflictException("Поездка изменилась. Обновите страницу и повторите действие");
    }
  }

  private async saveTripWithAudit(
    trip: TripEntity,
    actor: TripActor,
    action: "trip.created" | "trip.updated" | "trip.cancelled",
    tripUpdate?: Pick<TripUpdateEntity, "title" | "body">,
    transactionManager?: EntityManager,
  ): Promise<TripEntity> {
    // Optional injection preserves the small repository fixtures used by legacy unit tests.
    if (!this.dataSource) {
      const savedTrip = await this.tripsRepository.save(trip);
      if (tripUpdate) {
        await this.tripUpdatesRepository.save(this.tripUpdatesRepository.create({
          tripId: savedTrip.id,
          ...tripUpdate,
        }));
      }
      return savedTrip;
    }

    const save = async (manager: EntityManager) => {
      await this.lockImportedVersion(manager, trip);
      const savedTrip = await manager.save(TripEntity, trip);
      if (tripUpdate) {
        await manager.save(TripUpdateEntity, manager.create(TripUpdateEntity, {
          tripId: savedTrip.id,
          ...tripUpdate,
        }));
      }
      await AuditService.record(manager, {
        actorUserId: actor.id,
        organizerId: savedTrip.organizerId,
        tripId: savedTrip.id,
        action,
        targetType: "trip",
        targetId: savedTrip.id,
        metadata: {
          actorName: actor.name ?? "Организатор",
          organizerKind: savedTrip.organizer?.kind ?? null,
        },
      });
      return savedTrip;
    };
    return transactionManager ? save(transactionManager) : this.dataSource.transaction(save);
  }

  private async getOrCreateOrganizer(actor: {
    id: string;
    name?: string;
    role: "user" | "admin";
    phone?: string;
    phoneVerified: boolean;
  }): Promise<OrganizerEntity> {
    let user = await this.usersRepository.findOne({ where: { id: actor.id } });

    if (!user) {
      user = await this.usersRepository.save(
        this.usersRepository.create({
          id: actor.id,
          name: actor.name ?? "Организатор BikeTrips",
          email: null,
          role: actor.role,
          phoneNumber: actor.phone ?? null,
          phoneVerifiedAt: actor.phoneVerified ? new Date() : null,
          avatarUrl: null,
        }),
      );
    }

    const existingOrganizer = await this.organizersRepository.findOne({
      where: { userId: user.id, kind: "person" },
    });
    if (existingOrganizer) return existingOrganizer;

    const organizer = await this.organizersRepository.save(
      this.organizersRepository.create({
        userId: user.id,
        displayName: actor.name ?? user.name,
        bio: null,
        contactUrl: null,
        isVerified: false,
      }),
    );
    await this.organizerAccessService.ensureOwnerMembership(organizer.id, user.id);
    return organizer;
  }

  async update(
    id: string,
    dto: UpdateTripDto,
    actor: TripActor,
  ): Promise<TripEntity> {
    const { tripId, before } = await this.applyUpdate(id, dto, actor);
    const updatedTrip = await this.getBySlugOrId(tripId);
    await this.notifyAboutKeyChanges(updatedTrip, before);
    return updatedTrip;
  }

  private async applyUpdate(
    id: string,
    dto: UpdateTripDto,
    actor: TripActor,
  ): Promise<{ tripId: string; before: TripKeySnapshot }> {
    const trip = await this.getBySlugOrId(id);
    const access = await this.organizerAccessService.getTripAccess(trip, actor);
    if (!access.canEditTrip) {
      throw new ForbiddenException("You do not have access to edit this trip");
    }
    // Imported trips belong to a channel; admins fix them up while reviewing.
    const editsImportedTrip = trip.source !== "native" && access.isPlatformAdmin;
    if (
      trip.startAt.getTime() <= Date.now() ||
      trip.status === "cancelled" ||
      trip.status === "finished" ||
      trip.status === "rejected" ||
      (trip.moderationStatus === "pending_review" && !editsImportedTrip) ||
      trip.moderationStatus === "rejected"
    ) {
      throw new BadRequestException("Only an upcoming active trip can be edited");
    }
    if (dto.startAt !== undefined) this.validateStartAtInFuture(dto.startAt);
    this.validateUnknownFields(trip, dto);
    this.validateSurfaceComposition(
      dto.asphaltPercent !== undefined ? dto.asphaltPercent : trip.asphaltPercent,
      dto.unpavedPercent !== undefined ? dto.unpavedPercent : trip.unpavedPercent
    );
    const before = snapshotTripKeyFields(trip);
    const writableFields = this.mapUpdateFields(dto);
    const requiresRevision = trip.status === "published" && actor.role !== "admin";

    if (requiresRevision) {
      const moderatedUpdate = this.onlyChangedFields(
        trip,
        this.pickModeratedFields(writableFields),
        trip.pendingRevision,
      );
      const immediateUpdate = this.omitModeratedFields(writableFields);
      Object.assign(trip, immediateUpdate);

      if (Object.keys(moderatedUpdate).length > 0) {
        trip.pendingRevision = { ...(trip.pendingRevision ?? {}), ...moderatedUpdate };
        trip.moderationStatus = "pending_review";
        trip.moderationComment = null;
        trip.submittedForReviewAt = new Date();
      }
    } else {
      if (trip.source !== "telegram_import" && dto.title !== undefined && dto.title !== trip.title) {
        trip.publicSlug = await this.createUniqueSlug(dto.title, trip.id);
      }
      Object.assign(trip, writableFields);
    }
    const hasPublicUpdate = trip.status === "published" &&
      Object.keys(this.omitModeratedFields(writableFields)).length > 0;
    const savedTrip = await this.saveTripWithAudit(
      trip,
      actor,
      "trip.updated",
      hasPublicUpdate
        ? {
            title: "Детали поездки обновлены",
            body: `${actor.name ?? "Организатор"} изменил информацию от имени ${trip.organizer?.displayName ?? "организатора"}.`,
          }
        : undefined,
    );

    if (savedTrip.moderationStatus === "pending_review" && savedTrip.pendingRevision) {
      await this.safelyNotify(() => this.notificationsService.enqueueModerationSubmitted(savedTrip));
    }

    return { tripId: savedTrip.id, before };
  }

  private async notifyAboutKeyChanges(trip: TripEntity, before: TripKeySnapshot): Promise<void> {
    if (trip.status === "published") {
      await this.safelyNotify(() => this.notificationsService.enqueueTripKeyChanges(trip, before));
    }
  }

  private async safelyNotify(action: () => Promise<void>): Promise<void> {
    try {
      await action();
    } catch {
      // Notification delivery is secondary to an already committed trip mutation.
    }
  }

  async updateWithRouteFile(
    id: string,
    dto: UpdateTripDto,
    routeFile: UploadedRouteFile | undefined,
    coverImage: UploadedCoverImage | undefined,
    removeRouteFile: boolean,
    actor: TripActor,
  ): Promise<TripEntity> {
    if (routeFile) this.validateUploadedRouteFile(routeFile);
    if (coverImage) this.validateUploadedCoverImage(coverImage);
    const currentTrip = await this.getBySlugOrId(id);
    const stageCover = currentTrip.status === "published" && actor.role !== "admin";
    const { tripId, before } = await this.applyUpdate(id, dto, actor);

    if (routeFile) {
      await this.replaceRouteFile(tripId, routeFile);
    } else if (removeRouteFile) {
      await this.deleteRouteFiles(tripId);
    }
    if (coverImage) {
      if (stageCover) {
        await this.stageCoverImage(tripId, coverImage);
      } else {
        await this.replaceCoverImage(tripId, coverImage);
      }
    } else if (
      !stageCover &&
      dto.coverImage !== undefined &&
      !this.isUploadedCoverImageUrl(dto.coverImage)
    ) {
      await this.deleteCoverImage(tripId);
    }

    const updatedTrip = await this.getBySlugOrId(tripId);
    await this.notifyAboutKeyChanges(updatedTrip, before);
    return updatedTrip;
  }

  async transition(
    id: string,
    status: Extract<TripStatus, "published" | "cancelled" | "finished">,
    actor: { id: string; name?: string; role: "user" | "admin" },
    transactionManager?: EntityManager,
  ): Promise<TripEntity> {
    const trip = await this.getBySlugOrId(id);
    if (status === "published" && actor.role !== "admin") {
      throw new ForbiddenException("Only an administrator can publish a trip");
    }
    const access = await this.organizerAccessService.getTripAccess(trip, actor);
    if (!access.canEditTrip) {
      throw new ForbiddenException("You do not have access to change this trip status");
    }
    if (
      status === "cancelled" &&
      (trip.startAt.getTime() <= Date.now() ||
        trip.status === "cancelled" ||
        trip.status === "finished")
    ) {
      throw new BadRequestException("Only an upcoming active trip can be cancelled");
    }
    trip.status = status;
    const savedTrip = await this.saveTripWithAudit(
      trip,
      actor,
      status === "cancelled" ? "trip.cancelled" : "trip.updated",
      status === "published" || status === "cancelled"
        ? {
            title: status === "published" ? "Поездка опубликована" : "Поездка отменена",
            body: status === "published"
              ? "Организатор открыл запись на поездку."
              : `${actor.name ?? "Организатор"} отменил поездку от имени ${trip.organizer?.displayName ?? "организатора"}.`,
          }
        : undefined,
      transactionManager,
    );

    if (status === "cancelled" && !transactionManager) {
      await this.safelyNotify(() => this.notificationsService.enqueueTripCancelled(savedTrip));
    }

    return savedTrip;
  }

  async submitForReview(id: string, actor: TripActor): Promise<TripEntity> {
    const trip = await this.getBySlugOrId(id);
    const access = await this.organizerAccessService.getTripAccess(trip, actor);
    if (!access.canEditTrip) {
      throw new ForbiddenException("You do not have access to submit this trip for review");
    }
    if (actor.role === "admin") {
      if (trip.status !== "published") {
        trip.status = "published";
        trip.moderationStatus = "approved";
        trip.moderatedAt = new Date();
        trip.moderatedByUserId = actor.id;
        await this.tripsRepository.save(trip);
      }
      return this.getBySlugOrId(id);
    }
    if (trip.status !== "draft" && trip.status !== "changes_requested") {
      throw new BadRequestException("Only a draft or returned trip can be submitted");
    }

    trip.status = "pending_review";
    trip.moderationStatus = "pending_review";
    trip.moderationComment = null;
    trip.submittedForReviewAt = new Date();
    const savedTrip = await this.tripsRepository.save(trip);
    await this.safelyNotify(() => this.notificationsService.enqueueModerationSubmitted(savedTrip));
    return this.getBySlugOrId(id);
  }

  async withdrawReview(id: string, actor: TripActor): Promise<TripEntity> {
    const trip = await this.getBySlugOrId(id);
    const access = await this.organizerAccessService.getTripAccess(trip, actor);
    if (!access.canEditTrip) {
      throw new ForbiddenException("You do not have access to withdraw this trip from review");
    }
    if (trip.moderationStatus !== "pending_review") {
      throw new BadRequestException("This trip is not awaiting review");
    }

    if (trip.status === "published") {
      await this.deletePendingCoverImage(trip);
      trip.pendingRevision = null;
      trip.pendingCoverStorageKey = null;
      trip.moderationStatus = "approved";
    } else {
      trip.status = "draft";
      trip.moderationStatus = "draft";
    }
    trip.moderationComment = null;
    trip.submittedForReviewAt = null;
    return this.tripsRepository.save(trip);
  }

  async moderate(
    id: string,
    decision: "approve" | "request_changes" | "reject",
    comment: string | undefined,
    admin: TripActor,
  ): Promise<TripEntity> {
    if (admin.role !== "admin") {
      throw new ForbiddenException("Administrator access is required");
    }
    const normalizedComment = comment?.trim();
    if (decision !== "approve" && !normalizedComment) {
      throw new BadRequestException("Moderation comment is required");
    }

    const trip = await this.getBySlugOrId(id);
    if (isPastTrip(trip)) throw new BadRequestException("Поездка уже прошла");
    if (trip.moderationStatus !== "pending_review") {
      throw new BadRequestException("Trip is not awaiting review");
    }

    const isPublishedRevision = trip.status === "published";
    const before = snapshotTripKeyFields(trip);
    trip.moderatedAt = new Date();
    trip.moderatedByUserId = admin.id;
    trip.moderationComment = normalizedComment ?? null;

    if (decision === "approve") {
      if (isPublishedRevision && trip.pendingRevision) {
        const proposedTitle = trip.pendingRevision.title;
        if (trip.source !== "telegram_import" && typeof proposedTitle === "string" && proposedTitle !== trip.title) {
          trip.publicSlug = await this.createUniqueSlug(proposedTitle, trip.id);
        }
        if (
          "coverImage" in trip.pendingRevision &&
          !trip.pendingCoverStorageKey &&
          trip.coverImage &&
          this.isUploadedCoverImageUrl(trip.coverImage)
        ) {
          await this.deleteCoverImage(trip.id);
        }
        Object.assign(trip, trip.pendingRevision);
        // Revisions from the importer may carry a new start; jsonb keeps it as a string.
        if (typeof trip.startAt === "string") trip.startAt = new Date(trip.startAt);
        await this.promotePendingCoverImage(trip);
        trip.pendingRevision = null;
        trip.pendingCoverStorageKey = null;
      } else {
        trip.status = "published";
      }
      trip.moderationStatus = "approved";
      trip.moderationComment = null;
    } else if (decision === "request_changes") {
      trip.moderationStatus = "changes_requested";
      if (!isPublishedRevision) trip.status = "changes_requested";
    } else {
      await this.deletePendingCoverImage(trip);
      trip.pendingRevision = null;
      trip.pendingCoverStorageKey = null;
      trip.moderationStatus = "rejected";
      if (!isPublishedRevision) trip.status = "rejected";
    }

    const savedTrip = this.dataSource && trip.source === "telegram_import"
      ? await this.dataSource.transaction(async manager => {
          await this.lockImportedVersion(manager, trip);
          return manager.save(TripEntity, trip);
        })
      : await this.tripsRepository.save(trip);
    if (decision === "approve" && this.dataSource && trip.source === "telegram_import" && trip.managementMode === "platform") {
      try {
        await this.dataSource.transaction(manager => transferClubImports(manager, { tripId: trip.id }));
      } catch {
        console.warn("[BikeTrips] Club trip transfer deferred", trip.id);
      }
    }
    await this.safelyNotify(() =>
      this.notificationsService.enqueueModerationDecision(savedTrip, decision),
    );
    const moderatedTrip = await this.getBySlugOrId(savedTrip.id);
    if (decision === "approve" && isPublishedRevision) {
      await this.notifyAboutKeyChanges(moderatedTrip, before);
    }
    return moderatedTrip;
  }

  /** Finds an imported trip by its channel post link; used to stop duplicate imports. */
  async findImportedBySourceUrl(sourceUrl: string): Promise<TripEntity | null> {
    return this.tripsRepository.findOne({ where: { source: "telegram_import", sourceUrl } });
  }

  /**
   * Creates a trip from a channel post. It goes straight to the moderation queue and
   * never takes sign-ups on the site.
   */
  async createImported(
    fields: ImportedTripFields,
    target: ImportedTripTarget,
    transactionManager?: EntityManager,
  ): Promise<TripEntity> {
    this.validateStartAtInFuture(fields.startAt.toISOString());
    this.validateSurfaceComposition(fields.asphaltPercent, fields.unpavedPercent);
    const trip = this.tripsRepository.create({
      ...this.mapImportedFields(fields),
      source: "telegram_import",
      importSourceId: target.importSourceId,
      managementMode: "platform",
      sourceSyncMode: "automatic",
      organizerId: target.organizerId,
      importedOrganizerId: target.importedOrganizerId,
      cityId: target.cityId,
      maxParticipants: null,
      registrationMode: "automatic",
      coverImage: null,
      status: "pending_review",
      moderationStatus: "pending_review",
      moderationComment: target.moderationComment,
      submittedForReviewAt: new Date(),
      publicSlug: await this.createUniqueSlug(fields.title),
    });
    if (transactionManager) {
      const saved = await transactionManager.save(TripEntity, trip);
      await this.insertImportedLeaders(transactionManager, saved.id, target.leaders ?? []);
      return saved;
    }
    const savedTrip = this.dataSource
      ? await this.dataSource.transaction(async (manager) => {
          const saved = await manager.save(TripEntity, trip);
          await this.insertImportedLeaders(manager, saved.id, target.leaders ?? []);
          return saved;
        })
      : await this.tripsRepository.save(trip);
    return this.getBySlugOrId(savedTrip.id);
  }

  async insertImportedLeaders(
    manager: EntityManager,
    tripId: string,
    leaders: NonNullable<ImportedTripTarget["leaders"]>,
  ): Promise<void> {
    // A single explicit primary is allowed; additional organizer people stay non-primary.
    let hasPrimary = false;
    for (const leader of new Map(leaders.map((item) => [item.personOrganizerId, item])).values()) {
      const isPrimary: boolean = leader.isPrimary && !hasPrimary;
      hasPrimary ||= isPrimary;
      await manager.save(TripLeaderEntity, manager.create(TripLeaderEntity, {
        tripId,
        personOrganizerId: leader.personOrganizerId,
        status: "active",
        isPrimary,
        isPublic: true,
        canManage: false,
        source: "telegram_import",
      }));
    }
  }

  /**
   * Applies an edited channel post. A trip still under review is updated in place;
   * a published one gets the changes as a revision for the moderator.
   */
  async updateImported(
    id: string,
    fields: ImportedTripFields,
    moderationComment: string | null,
    target?: ImportedTripTarget,
  ): Promise<ImportedTripUpdateResult> {
    const trip = await this.getBySlugOrId(id);
    if (trip.managementMode === "organizer" || (trip.sourceSyncMode ?? "automatic") !== "automatic") return "locked";
    if (
      trip.startAt.getTime() <= Date.now() ||
      fields.startAt.getTime() <= Date.now() ||
      !["pending_review", "published"].includes(trip.status)
    ) {
      return "ignored";
    }
    if (target) await this.syncImportedAttribution(id, target);
    const changed = this.onlyChangedFields(
      trip,
      this.mapImportedFields(fields),
      trip.status === "published" ? trip.pendingRevision : null,
    );
    if (Object.keys(changed).length === 0) return "unchanged";
    const changedLabels = [
      ...new Set(
        Object.keys(changed).map((field) => importedFieldLabels[field as keyof TripEntity] ?? field),
      ),
    ];
    const comment = [`Изменено: ${changedLabels.join(", ")}.`, moderationComment]
      .filter(Boolean)
      .join("\n");

    if (trip.status === "pending_review") {
      Object.assign(trip, changed);
      trip.moderationComment = comment;
      await this.tripsRepository.save(trip);
      return "updated";
    }

    trip.pendingRevision = {
      ...(trip.pendingRevision ?? {}),
      ...changed,
      ...(changed.startAt ? { startAt: changed.startAt.toISOString() } : {}),
    };
    trip.moderationStatus = "pending_review";
    trip.moderationComment = comment;
    trip.submittedForReviewAt = new Date();
    await this.tripsRepository.save(trip);
    return "revision";
  }

  /** The channel cancelled the ride: cancel it right away, there are no sign-ups to lose. */
  async cancelImported(id: string): Promise<boolean> {
    const trip = await this.getBySlugOrId(id);
    if (trip.managementMode === "organizer" || (trip.sourceSyncMode ?? "automatic") !== "automatic") return false;
    if (trip.startAt.getTime() <= Date.now() || !["pending_review", "published"].includes(trip.status)) {
      return false;
    }

    const wasPublished = trip.status === "published";
    trip.status = "cancelled";
    if (!wasPublished) {
      // Nobody has seen it yet, so it simply leaves the moderation queue.
      trip.moderationStatus = "rejected";
      trip.moderationComment = "Поездка отменена в канале до модерации";
    }
    const savedTrip = await this.tripsRepository.save(trip);
    if (wasPublished) {
      await this.tripUpdatesRepository.save(
        this.tripUpdatesRepository.create({
          tripId: savedTrip.id,
          title: "Поездка отменена",
          body: "Организатор отменил поездку в Telegram-канале.",
        }),
      );
    }
    return true;
  }

  private async syncImportedAttribution(id: string, target: ImportedTripTarget): Promise<void> {
    if (!this.dataSource) return;
    await this.dataSource.transaction(async (manager) => {
      await manager.update(TripEntity, { id }, {
        organizerId: target.organizerId,
        importedOrganizerId: target.importedOrganizerId,
        importSourceId: target.importSourceId,
      });
      await manager.delete(TripLeaderEntity, { tripId: id, source: "telegram_import" });
      await this.insertImportedLeaders(manager, id, target.leaders ?? []);
    });
  }

  private hasConfirmedRecipient(trip: TripEntity): boolean {
    const organizer = trip.organizer;
    const posts = trip.importedPosts?.filter(post => !post.secondary) ?? [];
    return trip.source === "telegram_import" && trip.managementMode === "platform" &&
      !!organizer && organizer.id === trip.organizerId && organizer.kind !== "channel" &&
      !organizer.archivedAt && !organizer.mergedIntoOrganizerId &&
      posts.length === 1 && posts[0]?.attributionStatus === "resolved" &&
      posts[0].organizerResolution?.organizerId === organizer.id;
  }

  async takeOverImported(id: string, actor: TripActor, expectedOrganizerId?: string): Promise<TripEntity> {
    const saved = await this.tripsRepository.manager.transaction(async manager => {
      const trip = await manager.findOne(TripEntity, {
        where: isTripUuid(id) ? { id } : { publicSlug: id },
        lock: { mode: "pessimistic_write" },
      });
      if (!trip) throw new NotFoundException("Trip not found");
      if (isPastTrip(trip)) throw new BadRequestException("Поездка уже прошла");
      if (!trip.organizerId || trip.source !== "telegram_import" || trip.managementMode !== "platform") {
        throw new BadRequestException("Передача управления недоступна");
      }
      if ((actor.role === "admin" || expectedOrganizerId !== undefined) && expectedOrganizerId !== trip.organizerId) {
        throw new ConflictException("Проверьте получателя и подтвердите передачу заново");
      }
      const organizerId = trip.organizerId;
      trip.organizer = await manager.findOne(OrganizerEntity, {
        where: { id: organizerId }, lock: { mode: "pessimistic_read" },
      });
      trip.importedPosts = await manager.find(ImportedPostEntity, { where: { tripId: trip.id, secondary: false } });
      if (!this.hasConfirmedRecipient(trip)) {
        throw new BadRequestException("Сначала подтвердите организатора поездки");
      }
      const managers = await manager.find(OrganizerMembershipEntity, {
        where: { organizerId, status: "active", role: In(["owner", "admin"]) },
        lock: { mode: "pessimistic_read" },
      });
      if (actor.role !== "admin" && !managers.some(member => member.userId === actor.id)) {
        throw new ForbiddenException("Передача доступна владельцу или администратору организатора");
      }
      if (!managers.some(member => member.role === "owner")) {
        throw new BadRequestException("У организатора пока нет активного владельца");
      }
      await manager.update(TripEntity, trip.id, { managementMode: "organizer", sourceSyncMode: "compare" });
      await AuditService.record(manager, {
        actorUserId: actor.id, organizerId, tripId: trip.id, action: "trip.taken_over",
        targetType: "trip", targetId: trip.id,
        metadata: { sourceSyncMode: "compare", previousSourceSyncMode: trip.sourceSyncMode },
      });
      return trip;
    });
    await this.safelyNotify(() => this.notificationsService.enqueueOrganizerEvent({
      type: "trip_taken_over",
      recipientUserIds: [actor.id],
      critical: false,
      organizerId: saved.organizerId,
      organizerName: saved.organizer?.displayName,
      tripId: saved.id,
      tripTitle: saved.title,
      deduplicationKey: `takeover:${saved.id}`,
    }));
    return this.getBySlugOrId(saved.id);
  }

  async assertCanReviewSourceRevision(id: string, actor: TripActor): Promise<void> {
    const trip = await this.getBySlugOrId(id);
    // Platform staff can also dismiss unrecognized edits on automatic imports.
    if (actor.role !== "admin" && (trip.managementMode !== "organizer" || !["automatic", "compare"].includes(trip.sourceSyncMode ?? ""))) {
      throw new BadRequestException("No comparable source revision for this trip");
    }
    await this.organizerAccessService.assertCanManageTrip(trip, actor);
  }

  previewManagedSourceChanges(trip: TripEntity, fields: ImportedTripFields, baseline?: ImportedTripFields) {
    const display = (value: unknown) => value == null ? null :
      value instanceof Date ? value.toISOString() : Array.isArray(value) ? value.join(", ") : String(value);
    const labels: Partial<Record<keyof TripEntity, string>> = {
      startLat: "широта", startLng: "долгота", paceMin: "минимальный темп", paceMax: "максимальный темп",
      asphaltPercent: "асфальт, %", unpavedPercent: "грунт, %",
    };
    return compareImportGroups(trip, this.mapImportedFields(fields), baseline && this.mapImportedFields(baseline), true)
      .map(({ field, group, conflict, clearsValue, value }) => ({
        field, group, conflict, clearsValue, label: labels[field] ?? importedFieldLabels[field] ?? field,
        before: display(trip[field]), after: display(value),
      }));
  }

  async applyManagedSourceRevision(
    id: string,
    fields: ImportedTripFields,
    actor: TripActor,
    transactionManager: EntityManager,
    selectedFields: string[],
  ): Promise<TripEntity> {
    const trip = await this.getBySlugOrId(id);
    if ((trip.managementMode !== "organizer" && actor.role !== "admin") || trip.sourceSyncMode === "locked") {
      throw new BadRequestException("No comparable source revision for this trip");
    }
    await this.organizerAccessService.assertCanManageTrip(trip, actor);
    if (trip.pendingRevision || trip.pendingCoverStorageKey) {
      throw new ConflictException("Дождитесь решения модератора по текущим изменениям");
    }
    const mapped = this.mapImportedFields(fields);
    for (const { field, value } of compareImportGroups(trip, mapped, undefined, true)) {
      if (selectedFields.includes(field)) Object.assign(trip, { [field]: value });
    }
    if (selectedFields.includes("externalRegistrationUrl")) {
      const url = trip.externalRegistrationUrl;
      if (!url || !URL.canParse(url) || new URL(url).protocol !== "https:" || new URL(url).username || new URL(url).password) {
        throw new BadRequestException("Проверьте HTTPS-ссылку на запись");
      }
    }
    if (!this.validImportedCard(trip)) throw new BadRequestException("Проверьте параметры поездки");
    // A Telegram title edit must not break the public link already shared by the club.
    return this.saveTripWithAudit(trip, actor, "trip.updated", undefined, transactionManager);
  }

  validImportedCard(trip: TripEntity) {
    const { startLat, startLng, paceMin, paceMax, asphaltPercent, unpavedPercent, distanceKm } = trip;
    return Boolean(trip.title.trim() && trip.startLocationName.trim() && trip.description.trim() &&
      trip.startAt.getTime() > Date.now() &&
      ((startLat == null && startLng == null) || (startLat != null && startLng != null &&
        Math.abs(Number(startLat)) <= 90 && Math.abs(Number(startLng)) <= 180)) &&
      (distanceKm == null || (Number(distanceKm) > 0 && Number(distanceKm) < 100000)) &&
      (paceMin == null || paceMin > 0) && (paceMax == null || paceMax > 0) &&
      (paceMin == null || paceMax == null || paceMin <= paceMax) &&
      ((asphaltPercent == null && unpavedPercent == null) ||
        (asphaltPercent != null && unpavedPercent != null && asphaltPercent >= 0 &&
          unpavedPercent >= 0 && asphaltPercent + unpavedPercent === 100)));
  }

  async setImportedCoverImage(id: string, coverImage: UploadedCoverImage): Promise<void> {
    await this.replaceCoverImage(id, coverImage);
  }

  mapImportedFields(fields: ImportedTripFields): Partial<TripEntity> {
    return {
      title: fields.title,
      description: fields.description,
      startAt: fields.startAt,
      startLocationName: fields.startLocationName,
      startLat: fields.startLat === null ? null : fields.startLat.toFixed(6),
      startLng: fields.startLng === null ? null : fields.startLng.toFixed(6),
      distanceKm: fields.distanceKm === null ? null : fields.distanceKm.toFixed(1),
      paceMin: fields.paceMin,
      paceMax: fields.paceMax,
      difficulty: fields.difficulty,
      asphaltPercent: fields.asphaltPercent,
      unpavedPercent: fields.unpavedPercent,
      unpavedSurfaceDetails: fields.unpavedSurfaceDetails,
      routeDescription: fields.routeDescription,
      equipmentRequirements: fields.equipmentRequirements,
      rules: fields.rules,
      sourceUrl: fields.sourceUrl,
      externalRegistrationUrl: fields.externalRegistrationUrl,
    };
  }

  private mapWritableFields(dto: CreateTripDto): Partial<TripEntity> {
    return {
      title: dto.title,
      description: dto.description,
      startAt: new Date(dto.startAt),
      startLocationName: dto.startLocationName,
      startLat: dto.startLat === undefined ? null : String(dto.startLat),
      startLng: dto.startLng === undefined ? null : String(dto.startLng),
      distanceKm: String(dto.distanceKm),
      paceMin: dto.paceMin ?? null,
      paceMax: dto.paceMax ?? null,
      difficulty: dto.difficulty,
      asphaltPercent: dto.asphaltPercent,
      unpavedPercent: dto.unpavedPercent,
      unpavedSurfaceDetails: dto.unpavedSurfaceDetails ?? [],
      routeDescription: dto.routeDescription ?? null,
      equipmentRequirements: dto.equipmentRequirements ?? null,
      rules: dto.rules ?? null,
      maxParticipants: dto.maxParticipants ?? null,
      registrationMode: dto.registrationMode ?? "automatic",
      coverImage: dto.coverImage ?? null,
      organizerId: dto.organizerId,
      cityId: dto.cityId,
    };
  }

  async getRouteFileForDownload(id: string, actor: TripActor | null = null): Promise<RouteFileDownload> {
    const trip = await this.getBySlugOrId(id);
    const access = await this.organizerAccessService.getTripAccess(trip, actor);
    if (trip.status !== "published" && !access.canViewPrivate) {
      throw new NotFoundException("Route file not found");
    }

    const routeFile = trip.routeFiles?.[0];
    if (!routeFile) {
      throw new NotFoundException("Route file not found");
    }

    const filePath = this.getRouteFilePath(routeFile.storageKey);
    try {
      return {
        fileName: normalizeRouteFileName(routeFile.originalName),
        contentType: routeFile.contentType,
        content: await readFile(filePath),
      };
    } catch {
      throw new NotFoundException("Route file not found");
    }
  }

  async getCoverImageForDownload(
    id: string,
    actor: TripActor | null = null,
    format?: CoverImageFormat,
  ): Promise<CoverImageDownload> {
    // Only the organizer is needed for the visibility check; skip the full trip card joins.
    const trip = await this.tripsRepository.findOne({
      where: isTripUuid(id) ? { id } : { publicSlug: id },
      relations: { organizer: true },
    });
    if (!trip) {
      throw new NotFoundException("Cover image not found");
    }
    if (!isPublicTrip(trip) && !(await this.organizerAccessService.getTripAccess(trip, actor)).canViewPrivate) {
      throw new NotFoundException("Cover image not found");
    }
    if (!trip.coverImage || !this.isUploadedCoverImageUrl(trip.coverImage)) {
      throw new NotFoundException("Cover image not found");
    }

    const storageKey = await this.getStoredCoverImageKey(trip.id);
    let content: Buffer;
    try {
      content = await readFile(this.getCoverImagePath(storageKey));
    } catch {
      throw new NotFoundException("Cover image not found");
    }

    if (format === "jpeg") {
      return { contentType: "image/jpeg", content: await this.convertCoverImageToJpeg(content) };
    }

    return { contentType: this.getCoverImageContentType(storageKey), content };
  }

  async getPendingCoverImageForDownload(id: string, actor: TripActor): Promise<CoverImageDownload> {
    const trip = await this.getBySlugOrId(id);
    const access = await this.organizerAccessService.getTripAccess(trip, actor);
    if (!access.canViewPrivate) {
      throw new NotFoundException("Cover image not found");
    }
    if (!trip.pendingCoverStorageKey) {
      throw new NotFoundException("Cover image not found");
    }

    try {
      return {
        contentType: this.getCoverImageContentType(trip.pendingCoverStorageKey),
        content: await readFile(this.getCoverImagePath(trip.pendingCoverStorageKey)),
      };
    } catch {
      throw new NotFoundException("Cover image not found");
    }
  }

  private async replaceRouteFile(
    tripId: string,
    routeFile: UploadedRouteFile,
  ): Promise<void> {
    this.validateUploadedRouteFile(routeFile);
    await this.deleteRouteFiles(tripId);

    const originalName = normalizeRouteFileName(routeFile.originalname);
    const safeFileName = this.sanitizeRouteFileName(originalName);
    const storageKey = `${tripId}/${Date.now()}-${safeFileName}`;
    const filePath = this.getRouteFilePath(storageKey);

    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, routeFile.buffer);
    await this.routeFilesRepository.save(
      this.routeFilesRepository.create({
        tripId,
        originalName,
        contentType: "application/gpx+xml",
        storageKey,
      }),
    );
  }

  private async deleteRouteFiles(tripId: string): Promise<void> {
    const routeFiles = await this.routeFilesRepository.find({ where: { tripId } });

    await Promise.all(
      routeFiles.map(async (routeFile) => {
        await unlink(this.getRouteFilePath(routeFile.storageKey)).catch(() => undefined);
      }),
    );
    await this.routeFilesRepository.delete({ tripId });
  }

  private async replaceCoverImage(
    tripId: string,
    coverImage: UploadedCoverImage,
  ): Promise<void> {
    this.validateUploadedCoverImage(coverImage);
    await this.deleteCoverImage(tripId);

    const version = Date.now();
    const optimizedCoverImage = await this.optimizeCoverImage(coverImage);
    const storageKey = `${tripId}/${version}-cover.webp`;
    const filePath = this.getCoverImagePath(storageKey);
    const coverImageUrl = `/trips/${tripId}/cover-image?v=${version}`;

    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, optimizedCoverImage);
    await this.tripsRepository.update({ id: tripId }, { coverImage: coverImageUrl });
  }

  private async stageCoverImage(tripId: string, coverImage: UploadedCoverImage): Promise<void> {
    this.validateUploadedCoverImage(coverImage);
    const trip = await this.getBySlugOrId(tripId);
    await this.deletePendingCoverImage(trip);

    const version = Date.now();
    const optimizedCoverImage = await this.optimizeCoverImage(coverImage);
    const storageKey = `${tripId}/${version}-pending-cover.webp`;
    const filePath = this.getCoverImagePath(storageKey);
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, optimizedCoverImage);

    trip.pendingCoverStorageKey = storageKey;
    trip.pendingRevision = {
      ...(trip.pendingRevision ?? {}),
      coverImage: `/trips/${tripId}/pending-cover-image?v=${version}`,
    };
    trip.moderationStatus = "pending_review";
    trip.moderationComment = null;
    trip.submittedForReviewAt = new Date();
    await this.tripsRepository.save(trip);
    await this.safelyNotify(() => this.notificationsService.enqueueModerationSubmitted(trip));
  }

  private async promotePendingCoverImage(trip: TripEntity): Promise<void> {
    if (!trip.pendingCoverStorageKey) return;

    const directory = path.join(coverImagesDirectory, trip.id);
    const fileNames = await readdir(directory).catch(() => []);
    await Promise.all(
      fileNames
        .filter((fileName) => !trip.pendingCoverStorageKey?.endsWith(`/${fileName}`))
        .map((fileName) => unlink(path.join(directory, fileName)).catch(() => undefined)),
    );

    const version = Date.now();
    const promotedKey = `${trip.id}/${version}-cover.webp`;
    await rename(
      this.getCoverImagePath(trip.pendingCoverStorageKey),
      this.getCoverImagePath(promotedKey),
    );
    trip.coverImage = `/trips/${trip.id}/cover-image?v=${version}`;
  }

  private async deletePendingCoverImage(trip: TripEntity): Promise<void> {
    if (!trip.pendingCoverStorageKey) return;
    await unlink(this.getCoverImagePath(trip.pendingCoverStorageKey)).catch(() => undefined);
  }

  private async deleteCoverImage(tripId: string): Promise<void> {
    const trip = await this.tripsRepository.findOne({ where: { id: tripId } });
    if (!trip?.coverImage || !this.isUploadedCoverImageUrl(trip.coverImage)) return;

    await rm(path.join(coverImagesDirectory, tripId), { recursive: true, force: true });
  }

  private validateUploadedRouteFile(routeFile: UploadedRouteFile): void {
    if (!normalizeRouteFileName(routeFile.originalname).toLowerCase().endsWith(".gpx")) {
      throw new BadRequestException("Route file must use .gpx extension");
    }
    if (routeFile.size > maxRouteGpxBytes || routeFile.buffer.byteLength > maxRouteGpxBytes) {
      throw new BadRequestException("Route GPX file is too large");
    }
    if (!/<gpx[\s>]/i.test(routeFile.buffer.toString("utf8", 0, 512))) {
      throw new BadRequestException("Route file must contain GPX XML");
    }
  }

  private validateUploadedCoverImage(coverImage: UploadedCoverImage): void {
    if (!["image/jpeg", "image/png", "image/webp"].includes(coverImage.mimetype)) {
      throw new BadRequestException("Cover image must be JPEG, PNG or WebP");
    }
    if (coverImage.size > maxCoverImageBytes || coverImage.buffer.byteLength > maxCoverImageBytes) {
      throw new BadRequestException("Cover image is too large");
    }
  }

  private async optimizeCoverImage(coverImage: UploadedCoverImage): Promise<Buffer> {
    try {
      return await sharp(coverImage.buffer)
        .rotate()
        .resize({ width: coverImageWidth, withoutEnlargement: true })
        .webp({ quality: 78, effort: 5 })
        .toBuffer();
    } catch {
      throw new BadRequestException("Cover image could not be processed");
    }
  }

  private async convertCoverImageToJpeg(content: Buffer): Promise<Buffer> {
    try {
      return await sharp(content)
        .resize({ width: previewImageWidth, withoutEnlargement: true })
        .flatten({ background: "#ffffff" })
        .jpeg({ quality: 82, mozjpeg: true })
        .toBuffer();
    } catch {
      throw new NotFoundException("Cover image not found");
    }
  }

  private sanitizeRouteFileName(fileName: string): string {
    const normalized = path.basename(fileName).replace(/[^a-zA-Z0-9._-]+/g, "-");
    return normalized || "route.gpx";
  }

  private getRouteFilePath(storageKey: string): string {
    const filePath = path.join(routeFilesDirectory, storageKey);
    const relativePath = path.relative(routeFilesDirectory, filePath);
    if (relativePath.startsWith("..") || path.isAbsolute(relativePath)) {
      throw new BadRequestException("Invalid route file path");
    }

    return filePath;
  }

  private getCoverImagePath(storageKey: string): string {
    const decodedKey = decodeURIComponent(storageKey);
    const filePath = path.join(coverImagesDirectory, decodedKey);
    const relativePath = path.relative(coverImagesDirectory, filePath);
    if (relativePath.startsWith("..") || path.isAbsolute(relativePath)) {
      throw new BadRequestException("Invalid cover image path");
    }

    return filePath;
  }

  private isUploadedCoverImageUrl(coverImage: string): boolean {
    return /^\/trips\/[0-9a-f-]+\/cover-image(?:\?v=\d+)?$/i.test(coverImage);
  }

  private getCoverImageContentType(storageKey: string): string {
    const extension = path.extname(storageKey).toLowerCase();
    if (extension === ".png") return "image/png";
    if (extension === ".webp") return "image/webp";
    return "image/jpeg";
  }

  private async getStoredCoverImageKey(tripId: string): Promise<string> {
    const directory = path.join(coverImagesDirectory, tripId);
    const fileName = (await readdir(directory)).find((entry) => !entry.includes("-pending-cover"));
    if (!fileName) {
      throw new NotFoundException("Cover image not found");
    }

    return `${tripId}/${fileName}`;
  }

  private validateStartAtInFuture(startAt: string): void {
    if (new Date(startAt).getTime() <= Date.now()) {
      throw new BadRequestException("Trip start must be in the future");
    }
  }

  /** Only imported trips may keep distance, difficulty and surface as "Не указано". */
  private validateUnknownFields(trip: TripEntity, dto: UpdateTripDto): void {
    if (trip.source !== "native") return;
    const clearsRequiredField = (
      ["distanceKm", "difficulty", "asphaltPercent", "unpavedPercent"] as const
    ).some((field) => dto[field] === null);
    if (clearsRequiredField) {
      throw new BadRequestException("Distance, difficulty and surface are required");
    }
  }

  private validateSurfaceComposition(
    asphaltPercent: number | null,
    unpavedPercent: number | null
  ): void {
    if (asphaltPercent === null && unpavedPercent === null) return;
    if (asphaltPercent === null || unpavedPercent === null || asphaltPercent + unpavedPercent !== 100) {
      throw new BadRequestException("Asphalt and unpaved percentages must add up to 100");
    }
  }

  private mapUpdateFields(dto: UpdateTripDto): Partial<TripEntity> {
    const update: Partial<TripEntity> = {};

    if (dto.title !== undefined) update.title = dto.title;
    if (dto.description !== undefined) update.description = dto.description;
    if (dto.startAt !== undefined) update.startAt = new Date(dto.startAt);
    if (dto.startLocationName !== undefined) update.startLocationName = dto.startLocationName;
    if (dto.startLat !== undefined) update.startLat = String(dto.startLat);
    if (dto.startLng !== undefined) update.startLng = String(dto.startLng);
    if (dto.distanceKm !== undefined)
      update.distanceKm = dto.distanceKm === null ? null : String(dto.distanceKm);
    if (dto.paceMin !== undefined) update.paceMin = dto.paceMin;
    if (dto.paceMax !== undefined) update.paceMax = dto.paceMax;
    if (dto.difficulty !== undefined) update.difficulty = dto.difficulty;
    if (dto.asphaltPercent !== undefined) update.asphaltPercent = dto.asphaltPercent;
    if (dto.unpavedPercent !== undefined) update.unpavedPercent = dto.unpavedPercent;
    if (dto.unpavedSurfaceDetails !== undefined)
      update.unpavedSurfaceDetails = dto.unpavedSurfaceDetails;
    if (dto.routeDescription !== undefined) update.routeDescription = dto.routeDescription;
    if (dto.equipmentRequirements !== undefined)
      update.equipmentRequirements = dto.equipmentRequirements;
    if (dto.rules !== undefined) update.rules = dto.rules;
    if (dto.maxParticipants !== undefined) update.maxParticipants = dto.maxParticipants;
    if (dto.registrationMode !== undefined) update.registrationMode = dto.registrationMode;
    if (dto.coverImage !== undefined) update.coverImage = dto.coverImage;
    if (dto.cityId !== undefined) update.cityId = dto.cityId;

    return update;
  }

  private pickModeratedFields(update: Partial<TripEntity>): Partial<TripEntity> {
    const moderated: Partial<TripEntity> = {};
    for (const field of moderatedTextFields) {
      if (field in update) {
        Object.assign(moderated, { [field]: update[field] });
      }
    }
    return moderated;
  }

  private omitModeratedFields(update: Partial<TripEntity>): Partial<TripEntity> {
    const immediate = { ...update };
    for (const field of moderatedTextFields) {
      delete immediate[field];
    }
    return immediate;
  }

  private onlyChangedFields(
    trip: TripEntity,
    update: Partial<TripEntity>,
    pendingRevision: Record<string, unknown> | null,
  ): Partial<TripEntity> {
    const changed: Partial<TripEntity> = {};
    for (const [field, value] of Object.entries(update)) {
      const currentValue = pendingRevision && field in pendingRevision
        ? pendingRevision[field]
        : trip[field as keyof TripEntity];
      const normalizedCurrent = currentValue instanceof Date
        ? currentValue.toISOString()
        : currentValue;
      const normalizedNext = value instanceof Date ? value.toISOString() : value;
      if (JSON.stringify(normalizedCurrent) !== JSON.stringify(normalizedNext)) {
        Object.assign(changed, { [field]: value });
      }
    }
    return changed;
  }

  private async createUniqueSlug(title: string, excludedTripId?: string): Promise<string> {
    const baseSlug = slugifyTripTitle(title);
    const fallbackSlug = `trip-${Date.now()}`;
    const slug = baseSlug || fallbackSlug;
    let candidate = slug;
    let suffix = 2;

    while (
      await this.tripsRepository.exists({
        where: {
          publicSlug: candidate,
          ...(excludedTripId ? { id: Not(excludedTripId) } : {}),
        },
      })
    ) {
      candidate = `${slug}-${suffix}`;
      suffix += 1;
    }

    return candidate;
  }
}
