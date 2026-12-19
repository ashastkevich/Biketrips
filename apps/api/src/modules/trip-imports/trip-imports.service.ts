import { createHash } from "node:crypto";

import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { InjectDataSource, InjectRepository } from "@nestjs/typeorm";
import type { ImportRunResult, ImportSourceSummary, ManualAttributionInput, SourceRevisionPreview, OrganizerResolution } from "@biketrips/domain";
import { DataSource, In, Repository } from "typeorm";

import { ImportSourceEntity } from "../../infrastructure/database/entities/import-source.entity.js";
import { ImportedPostEntity } from "../../infrastructure/database/entities/imported-post.entity.js";
import { OrganizerAliasEntity } from "../../infrastructure/database/entities/organizer-alias.entity.js";
import { OrganizerExternalIdentityEntity } from "../../infrastructure/database/entities/organizer-external-identity.entity.js";
import { TelegramAccountEntity } from "../../infrastructure/database/entities/telegram-account.entity.js";
import { UserEntity } from "../../infrastructure/database/entities/user.entity.js";
import { OrganizerEntity } from "../../infrastructure/database/entities/organizer.entity.js";
import { TripEntity } from "../../infrastructure/database/entities/trip.entity.js";
import { TripLeaderEntity } from "../../infrastructure/database/entities/trip-leader.entity.js";
import { AuditService } from "../audit/audit.service.js";
import { snapshotTripKeyFields } from "../notifications/trip-key-changes.js";
import { NotificationsService } from "../notifications/notifications.service.js";
import { refreshImportedLeaders } from "../organizers/imported-leader-snapshot.js";
import { ImportedOrganizerResolverService } from "../organizers/imported-organizer-resolver.service.js";
import { TripsService, type ImportedTripFields, type ImportedTripTarget } from "../trips/trips.service.js";
import { readPostAttribution } from "./attribution-editor.js";
import type { TelegramChannelPost } from "./telegram-channel-preview.js";
import { TripImportGateway } from "./trip-import.gateway.js";
import {
  buildTripDraft,
  type DraftCheck,
  type PostExtraction,
  type PostKind,
} from "./trip-post-extraction.js";

// The channel posts 5-10 announcements a day; 40 posts cover several days between runs.
const postsPerRun = 40;
const recentPostsInSummary = 50;

const skipReasons: Record<Exclude<PostKind, "single_trip">, string> = {
  digest: "Список поездок",
  multi_day_tour: "Многодневный тур",
  cancellation: "Отмена поездки",
  not_cycling: "Не велопоездка",
  other: "Не анонс поездки",
};

const unknownFieldLabels: Record<string, string> = {
  distanceKm: "дистанция",
  difficulty: "сложность",
  asphaltPercent: "покрытие",
};

type PostOutcome = Exclude<keyof ImportRunResult, "alreadyRunning">;

@Injectable()
export class TripImportsService {
  constructor(
    @InjectRepository(ImportSourceEntity)
    private readonly sourcesRepository: Repository<ImportSourceEntity>,
    @InjectRepository(ImportedPostEntity)
    private readonly postsRepository: Repository<ImportedPostEntity>,
    @Inject(TripsService)
    private readonly tripsService: TripsService,
    @Inject(TripImportGateway)
    private readonly gateway: TripImportGateway,
    @Inject(NotificationsService)
    private readonly notificationsService: NotificationsService,
    @Inject(ImportedOrganizerResolverService)
    private readonly organizerResolver: ImportedOrganizerResolverService,
    @InjectDataSource()
    private readonly dataSource: DataSource,
  ) {}

  async runEnabledSources(): Promise<ImportRunResult> {
    const sources = await this.sourcesRepository.find({ where: { enabled: true } });
    const total = emptyResult();
    for (const source of sources) {
      const result = await this.runSource(source);
      for (const key of Object.keys(total) as PostOutcome[]) total[key] += result[key];
    }
    return total;
  }

  async runSourceById(id: string): Promise<ImportRunResult> {
    const source = await this.sourcesRepository.findOne({ where: { id } });
    if (!source) throw new NotFoundException("Import source not found");
    return this.runSource(source);
  }

  async runSource(source: ImportSourceEntity): Promise<ImportRunResult> {
    // Two runs of the same source race and create duplicate trips: both read the
    // post record before either saves it. A Postgres advisory lock covers every
    // entry point (scheduler, admin button, a second API process), unlike an
    // in-memory flag. The lock lives on this query runner's connection.
    const lockRunner = this.dataSource.createQueryRunner();
    await lockRunner.connect();
    const lockKey = `trip-import:${source.id}`;
    let locked = false;
    try {
      [{ locked }] = (await lockRunner.query(
        `SELECT pg_try_advisory_lock(hashtext($1)) AS locked`,
        [lockKey]
      )) as [{ locked: boolean }];
      if (!locked) {
        console.warn(`[BikeTrips] Import from @${source.handle} is already running, skipping`);
        return { ...emptyResult(), alreadyRunning: true };
      }

      const result = emptyResult();
      try {
        const posts = await this.gateway.fetchPosts(source.handle, postsPerRun);
        // Oldest first, so a cancellation edit is applied after the trip it cancels exists.
        for (const post of [...posts].sort((a, b) => a.messageId - b.messageId)) {
          result[await this.importPost(source, post)] += 1;
        }
        source.lastError = null;
      } catch (error) {
        source.lastError = describeError(error);
        console.error(`[BikeTrips] Import from @${source.handle} failed`, error);
      }
      source.lastRunAt = new Date();
      await this.sourcesRepository.update({ id: source.id }, { lastError: source.lastError, lastRunAt: source.lastRunAt });
      try {
        await this.notificationsService.enqueueImportSummary(source.handle, result);
      } catch (error) {
        // The import itself succeeded; a missed summary only delays the moderators.
        console.error(`[BikeTrips] Could not queue the import summary for @${source.handle}`, error);
      }
      return result;
    } finally {
      try {
        if (locked) await lockRunner.query(`SELECT pg_advisory_unlock(hashtext($1))`, [lockKey]);
      } finally {
        await lockRunner.release();
      }
    }
  }

  async listSources(): Promise<ImportSourceSummary[]> {
    const sources = await this.sourcesRepository.find({
      relations: { city: true },
      order: { handle: "ASC" },
    });
    return Promise.all(
      sources.map(async (source) => {
        const posts = await this.postsRepository.find({
          where: { sourceId: source.id },
          relations: { trip: true },
          order: { postedAt: "DESC" },
          take: recentPostsInSummary,
        });
        return {
          id: source.id,
          handle: source.handle,
          title: source.title,
          city: source.city.name,
          enabled: source.enabled,
          lastRunAt: source.lastRunAt?.toISOString() ?? null,
          lastError: source.lastError,
          recentPosts: posts.map((post) => ({
            id: post.id,
            messageId: post.messageId,
            url: post.url,
            postedAt: post.postedAt.toISOString(),
            excerpt: excerptOf(post.text),
            kind: post.kind,
            status: post.status,
            skipReason: post.skipReason,
            tripId: post.tripId,
            tripSlug: post.trip?.publicSlug ?? null,
            tripTitle: post.trip?.title ?? null,
            extractedAt: post.extractedAt?.toISOString() ?? null,
          })),
        };
      }),
    );
  }

  private async importPost(
    source: ImportSourceEntity,
    post: TelegramChannelPost,
  ): Promise<PostOutcome> {
    const textHash = hashText(post.text);
    const record =
      (await this.postsRepository.findOne({
        where: { sourceId: source.id, messageId: post.messageId },
      })) ??
      this.postsRepository.create({
        sourceId: source.id,
        messageId: post.messageId,
        tripId: null,
      });

    // Unchanged posts cost nothing: the model only sees new and edited posts.
    if (record.id && record.textHash === textHash && record.status !== "error") {
      return "unchanged";
    }

    Object.assign(record, {
      url: post.url,
      postedAt: new Date(post.postedAt),
      text: post.text,
      coverUrl: post.coverUrl,
    });

    // A new edit supersedes any earlier proposal, even when extraction fails.
    if (record.tripId) {
      record.sourceRevision = null;
      record.sourceRevisionReceivedAt = null;
    }
    if (!post.text.trim()) {
      if (record.tripId) {
        this.setSourceRevision(record, { kind: "unrecognized", url: post.url });
        return this.finish(record, textHash, { status: "imported", skipReason: "Текст анонса удалён" }, "unchanged");
      }
      return this.finish(record, textHash, { status: "skipped", skipReason: "Пост без текста" });
    }

    let extraction: PostExtraction | null;
    try {
      extraction = (await this.gateway.extract(post)).extraction;
    } catch (error) {
      // The hash is left as it was, so the post is retried on the next run.
      return this.finish(record, record.textHash ?? "", {
        status: "error",
        skipReason: describeError(error),
      });
    }
    if (!extraction) {
      return this.finish(record, record.textHash ?? "", {
        status: "error",
        skipReason: "Модель не вернула результат",
      });
    }

    record.kind = extraction.kind;
    record.extraction = extraction as unknown as Record<string, unknown>;
    record.extractedAt = new Date();

    if (record.tripId) {
      return this.applyEditedPost(record, textHash, post, extraction);
    }

    if (extraction.kind !== "single_trip" || !extraction.trip) {
      const skipReason =
        extraction.kind === "single_trip" ? "Нет данных поездки" : skipReasons[extraction.kind];
      return this.finish(record, textHash, { status: "skipped", skipReason });
    }

    const check = buildTripDraft(post, extraction.trip);
    const fields = toImportedTripFields(check);
    if (!fields) {
      return this.finish(record, textHash, {
        status: "skipped",
        skipReason: "Не указаны дата, время или место старта",
      });
    }
    if (fields.startAt.getTime() <= Date.now()) {
      return this.finish(record, textHash, { status: "skipped", skipReason: "Поездка уже прошла" });
    }

    let resolution: OrganizerResolution;
    try {
      resolution = await this.organizerResolver.resolve(source, extraction.trip.attribution);
      record.organizerResolution = resolution as unknown as Record<string, unknown>;
      record.attributionStatus = resolution.status;
      record.attributionReviewedAt = null;
      record.attributionReviewedByUserId = null;
    } catch (error) {
      return this.finish(record, record.textHash ?? "", {
        status: "error",
        skipReason: `Организатор не разрешён: ${describeError(error)}`,
      });
    }

    // A post must never produce two trips. The advisory lock in runSource covers the
    // common race; this lookup plus the unique index on trips.source_url are the
    // backstop for anything it misses (e.g. a post record that lost its tripId).
    const existingTrip = await this.tripsService.findImportedBySourceUrl(fields.sourceUrl);
    if (existingTrip) {
      record.tripId = existingTrip.id;
      return this.finish(record, textHash, { status: "imported", skipReason: null }, "unchanged");
    }

    let trip;
    try {
      trip = await this.tripsService.createImported(fields, this.importTarget(source, resolution,
        buildModerationNote(source, extraction, check)));
    } catch (error) {
      // Lost a race against another run anyway: adopt the trip it created.
      if (!isUniqueViolation(error)) throw error;
      const winner = await this.tripsService.findImportedBySourceUrl(fields.sourceUrl);
      if (!winner) throw error;
      record.tripId = winner.id;
      return this.finish(record, textHash, { status: "imported", skipReason: null }, "unchanged");
    }
    await this.attachCover(trip.id, post.coverUrl);
    record.tripId = trip.id;
    return this.finish(record, textHash, { status: "imported", skipReason: null }, "created");
  }

  /** The post behind an imported trip was edited: cancel it or pass the changes on. */
  private async applyEditedPost(
    record: ImportedPostEntity,
    textHash: string,
    post: TelegramChannelPost,
    extraction: PostExtraction,
  ): Promise<PostOutcome> {
    const tripId = record.tripId as string;

    if (extraction.kind === "cancellation") {
      const cancelled = await this.tripsService.cancelImported(tripId);
      if (!cancelled) this.setSourceRevision(record, { kind: "cancellation", url: post.url });
      return this.finish(
        record,
        textHash,
        { status: "imported", skipReason: cancelled ? "Отменена в канале" : "Изменение источника ожидает проверки" },
        cancelled ? "cancelled" : "unchanged",
      );
    }

    const fields =
      extraction.kind === "single_trip" && extraction.trip
        ? toImportedTripFields(buildTripDraft(post, extraction.trip))
        : null;
    if (!fields) {
      this.setSourceRevision(record, { kind: "unrecognized", url: post.url, text: post.text });
      return this.finish(
        record,
        textHash,
        { status: "imported", skipReason: "Пост изменён и больше не похож на анонс" },
        "unchanged",
      );
    }

    // Comparing a managed trip must not create organizers from an unaccepted edit.
    const current = await this.tripsService.getBySlugOrId(tripId);
    if (current.managementMode === "organizer" || current.sourceSyncMode === "compare") {
      this.setSourceRevision(record, serializeSourceRevision(fields));
      return this.finish(record, textHash, { status: "imported", skipReason: "Новая версия источника ожидает проверки" }, "unchanged");
    }
    const check = buildTripDraft(post, extraction.trip!);
    const source = await this.sourcesRepository.findOneOrFail({ where: { id: record.sourceId } });
    let resolution: OrganizerResolution;
    try {
      resolution = await this.organizerResolver.resolve(source, extraction.trip!.attribution);
    } catch (error) {
      return this.finish(record, record.textHash ?? "", {
        status: "error", skipReason: `Организатор не разрешён: ${describeError(error)}`,
      });
    }
    const outcome = await this.tripsService.updateImported(
      tripId,
      fields,
      `Пост в канале изменён. ${buildModerationNote(source, extraction, check)}`,
      this.importTarget(source, resolution, buildModerationNote(source, extraction, check)),
    );
    if (outcome === "locked") {
      this.setSourceRevision(record, serializeSourceRevision(fields));
    } else if (outcome !== "ignored") {
      record.organizerResolution = resolution as unknown as Record<string, unknown>;
      record.attributionStatus = resolution.status;
    }
    return this.finish(
      record,
      textHash,
      { status: "imported", skipReason: outcome === "locked" ? "Новая версия источника ожидает проверки" : null },
      outcome === "updated" || outcome === "revision" ? "updated" : "unchanged",
    );
  }

  private importTarget(
    source: ImportSourceEntity,
    resolution: OrganizerResolution,
    moderationComment: string,
  ): ImportedTripTarget {
    return {
      importSourceId: source.id,
      organizerId: resolution.organizerId,
      importedOrganizerId: resolution.organizerId,
      leaders: resolution.leaders,
      cityId: source.cityId,
      moderationComment,
    };
  }

  private setSourceRevision(record: ImportedPostEntity, revision: Record<string, unknown>): void {
    record.sourceRevision = revision;
    record.sourceRevisionReceivedAt = new Date();
  }

  async reviewAttribution(id: string, organizerId: string | null, actorId: string) {
    const result = await this.dataSource.transaction(async (manager) => {
      const post = await manager.getRepository(ImportedPostEntity)
        .createQueryBuilder("post")
        .innerJoinAndSelect("post.trip", "trip")
        .where("post.id = :id", { id })
        .setLock("pessimistic_write", undefined, ["post", "trip"])
        .getOne();
      if (!post?.tripId || !post.trip) throw new NotFoundException("Imported trip post not found");
      if (post.trip.managementMode !== "platform") throw new ConflictException("Поездка уже передана организатору");
      if (organizerId) {
        if (await manager.exists(ImportSourceEntity, { where: { fallbackOrganizerId: organizerId } })) {
          throw new BadRequestException("Уточните организатора поездки");
        }
        const organizer = await manager.findOne(OrganizerEntity, { where: { id: organizerId } });
        if (!organizer || organizer.kind === "channel" || organizer.archivedAt) {
          throw new BadRequestException("An active person or club organizer is required");
        }
        post.trip.organizerId = organizerId;
        post.trip.importedOrganizerId = organizerId;
        await manager.save(TripEntity, post.trip);
      }
      // "Leave unconfirmed" keeps the organizer the chain picked (PRD 13.5): the doubt is
      // recorded as a status, never as an empty organizer.
      post.attributionStatus = organizerId ? "resolved" : "unknown";
      post.attributionReviewedAt = new Date();
      post.attributionReviewedByUserId = actorId;
      post.organizerResolution = {
        ...(post.organizerResolution ?? {}),
        status: post.attributionStatus,
        organizerId: organizerId ?? post.trip.organizerId,
        algorithmVersion: "manual-attribution-v1",
        reasons: ["manual_admin_review"],
      };
      await manager.save(ImportedPostEntity, post);
      await AuditService.record(manager, {
        actorUserId: actorId,
        organizerId,
        tripId: post.tripId,
        action: "import.attribution_reviewed",
        targetType: "imported_post",
        targetId: post.id,
        metadata: { organizerId },
      });
      return { id: post.id, tripId: post.tripId, status: post.attributionStatus, organizerId };
    });
    await this.safelyNotify(() => this.notificationsService.enqueueOrganizerEvent({
      type: "attribution_reviewed", recipientUserIds: [actorId], critical: false,
      organizerId, tripId: result.tripId, deduplicationKey: `attribution:${result.id}`,
    }));
    return result;
  }

  /**
   * A moderator corrects the acting parties straight in the moderation queue: who organizes,
   * who leads, where riders sign up. Any party the post names may be chosen, contacts included
   * — that is a human decision, not the importer's guess. The trip then stops taking automatic
   * source updates, so a later edit in the channel cannot quietly undo this choice.
   */
  async applyManualAttribution(postId: string, input: ManualAttributionInput, actorId: string) {
    const result = await this.dataSource.transaction(async (manager) => {
      const post = await manager.getRepository(ImportedPostEntity).createQueryBuilder("post")
        .innerJoinAndSelect("post.trip", "trip")
        .where("post.id = :postId", { postId })
        .setLock("pessimistic_write", undefined, ["post", "trip"]).getOne();
      if (!post?.trip) throw new NotFoundException("Анонс не найден");
      const trip = post.trip;
      if (trip.source !== "telegram_import" || trip.managementMode !== "platform") {
        throw new ConflictException("Назначения этой поездки меняет команда организатора");
      }
      if (input.version !== undefined && input.version !== post.updatedAt.toISOString() + "/" + trip.updatedAt.toISOString()) {
        throw new ConflictException("Анонс или поездка изменились. Обновите страницу и проверьте назначения.");
      }
      const attribution = readPostAttribution(post) ?? {
        organizations: [], people: [], contacts: [], sourceUsage: "unknown" as const,
      };
      const resolver = new ImportedOrganizerResolverService(
        manager.getRepository(OrganizerEntity), manager.getRepository(UserEntity),
        manager.getRepository(OrganizerAliasEntity), manager.getRepository(OrganizerExternalIdentityEntity),
        manager.getRepository(TelegramAccountEntity), manager.getRepository(ImportSourceEntity),
      );
      const selected = new Map<string, OrganizerEntity>();
      for (const ref of new Set([input.organizerRef, ...(input.leaderRefs ?? [])])) {
        if (ref) selected.set(ref, await resolver.profileForOption(attribution, ref, trip.cityId));
      }
      const organizer = input.organizerRef ? selected.get(input.organizerRef) : null;
      if (organizer && await manager.exists(ImportSourceEntity, { where: { fallbackOrganizerId: organizer.id } })) {
        throw new BadRequestException("Выберите реальный клуб или человека вместо профиля источника");
      }
      const leaders = input.leaderRefs?.map(ref => ({ profile: selected.get(ref)!, isPrimary: ref === input.primaryLeaderRef }));
      if (leaders?.some(leader => leader.profile.kind !== "person")) {
        throw new BadRequestException("Ведущим может быть только человек");
      }
      if (leaders && new Set(leaders.map(leader => leader.profile.id)).size !== leaders.length) {
        throw new BadRequestException("Один и тот же ведущий выбран дважды");
      }
      if (input.primaryLeaderRef && !input.leaderRefs?.includes(input.primaryLeaderRef)) {
        throw new BadRequestException("Отметьте основного ведущего в списке ведущих");
      }
      if (organizer) {
        trip.organizerId = organizer.id;
        trip.importedOrganizerId = organizer.id;
      }
      if (input.registrationUrl !== undefined) {
        trip.externalRegistrationUrl = input.registrationUrl;
      }
      // Manual attribution must survive the channel editing its post afterwards.
      trip.sourceSyncMode = "compare";
      await manager.save(TripEntity, trip);

      if (leaders) {
        // Only imported and previously manual assignments are replaced; a club's own stay.
        await manager.delete(TripLeaderEntity, {
          tripId: trip.id,
          source: In(["telegram_import", "manual"]), status: "active", canManage: false, isPublic: true,
        });
        let hasPrimary = false;
        for (const leader of leaders) {
          const isPrimary: boolean = leader.isPrimary && !hasPrimary;
          hasPrimary ||= isPrimary;
          await manager.save(TripLeaderEntity, manager.create(TripLeaderEntity, {
            tripId: trip.id,
            personOrganizerId: leader.profile.id,
            status: "active",
            isPrimary,
            isPublic: true,
            canManage: false,
            source: "manual",
          }));
        }
      }

      if (organizer) post.attributionStatus = "resolved";
      post.attributionReviewedAt = new Date();
      post.attributionReviewedByUserId = actorId;
      post.organizerResolution = {
        ...(post.organizerResolution ?? {}),
        status: post.attributionStatus,
        organizerId: trip.organizerId,
        algorithmVersion: "manual-attribution-v2",
        reasons: ["manual_moderation_edit"],
      };
      await manager.save(ImportedPostEntity, post);
      if (leaders) await refreshImportedLeaders(manager, trip.id);
      await AuditService.record(manager, {
        actorUserId: actorId,
        organizerId: trip.organizerId,
        tripId: trip.id,
        action: "import.attribution_reviewed",
        targetType: "imported_post",
        targetId: post.id,
        metadata: {
          organizerRef: input.organizerRef ?? null,
          leaderRefs: input.leaderRefs ?? null,
          registrationUrl: input.registrationUrl ?? null,
          source: "moderation",
        },
      });
      return { tripId: trip.id, organizerId: trip.organizerId, status: post.attributionStatus ?? "unknown" };
    });

    await this.safelyNotify(() => this.notificationsService.enqueueOrganizerEvent({
      type: "attribution_reviewed", recipientUserIds: [actorId], critical: false,
      organizerId: result.organizerId, tripId: result.tripId,
      deduplicationKey: `attribution:${postId}`,
    }));
    return result;
  }

  private preview(post: ImportedPostEntity, trip: TripEntity): SourceRevisionPreview {
    const revision = post.sourceRevision!;
    const kind = revision.kind === "trip" || revision.kind === "cancellation" ? revision.kind : "unrecognized";
    const fields = kind === "trip" ? deserializeSourceRevision(revision) : null;
    const changes = fields ? this.tripsService.previewManagedSourceChanges(trip, fields) : [];
    const version = hashText(JSON.stringify([post.id, post.sourceRevisionReceivedAt, revision, trip.updatedAt,
      trip.status, trip.managementMode, trip.organizerId, changes]));
    const active = ["published", "pending_review"].includes(trip.status) && trip.startAt.getTime() > Date.now();
    const canApply = trip.sourceSyncMode === "compare" && active && (kind === "cancellation" ||
      (!!fields && fields.startAt.getTime() > Date.now() && changes.length > 0));
    return { version, kind, changes, canApply };
  }

  async previewSourceRevision(id: string, actor: { id: string; role: "user" | "admin" }) {
    await this.tripsService.assertCanReviewSourceRevision(id, actor);
    const post = await this.postsRepository.createQueryBuilder("post")
      .innerJoinAndSelect("post.trip", "trip")
      .where("post.tripId = :id AND post.sourceRevision IS NOT NULL", { id })
      .orderBy("post.sourceRevisionReceivedAt", "DESC").addOrderBy("post.id", "DESC").getOne();
    if (!post?.trip) throw new NotFoundException("Изменения уже обработаны");
    return this.preview(post, post.trip);
  }

  async reviewSourceRevision(
    id: string,
    apply: boolean,
    actor: { id: string; role: "user" | "admin" },
    version: string,
  ) {
    const result = await this.dataSource.transaction(async (manager) => {
      const post = await manager.getRepository(ImportedPostEntity).createQueryBuilder("post")
        .innerJoinAndSelect("post.trip", "trip")
        .leftJoinAndSelect("trip.routeFiles", "routeFiles")
        .where("post.tripId = :id AND post.sourceRevision IS NOT NULL", { id })
        .orderBy("post.sourceRevisionReceivedAt", "DESC").addOrderBy("post.id", "DESC")
        .setLock("pessimistic_write", undefined, ["post", "trip"])
        .getOne();
      if (!post?.tripId || !post.sourceRevision || !post.trip) throw new NotFoundException("Source revision not found");
      await this.tripsService.assertCanReviewSourceRevision(post.tripId, actor);
      const preview = this.preview(post, post.trip);
      if (preview.version !== version) throw new ConflictException("Данные изменились. Сравните новую версию ещё раз.");
      const before = snapshotTripKeyFields(post.trip);
      let updated: TripEntity | undefined;
      if (apply && !preview.canApply) throw new BadRequestException("Эту версию нельзя применить автоматически");
      if (apply) {
        const revision = post.sourceRevision;
        if (revision.kind === "cancellation") {
          updated = await this.tripsService.transition(post.tripId, "cancelled", actor, manager);
        } else if (revision.kind === "trip") {
          updated = await this.tripsService.applyManagedSourceRevision(
            post.tripId,
            deserializeSourceRevision(revision),
            actor,
            manager,
          );
        } else {
          throw new BadRequestException("This source revision cannot be applied automatically");
        }
      }
      post.sourceRevision = null;
      post.sourceRevisionReceivedAt = null;
      post.skipReason = apply ? "Версия источника обработана" : "Версия источника отклонена";
      await manager.save(ImportedPostEntity, post);
      await AuditService.record(manager, {
        actorUserId: actor.id,
        organizerId: post.trip.organizerId,
        tripId: post.tripId,
        action: apply ? "import.source_revision_applied" : "import.source_revision_dismissed",
        targetType: "imported_post",
        targetId: post.id,
        metadata: { version, kind: preview.kind, fields: preview.changes.map(change => change.field) },
      });
      return { tripId: post.tripId, organizerId: post.trip.organizerId, updated, before };
    });
    const trip = result.updated;
    if (trip?.status === "cancelled") {
      await this.safelyNotify(() => this.notificationsService.enqueueTripCancelled(trip));
    } else if (trip?.status === "published") {
      await this.safelyNotify(() => this.notificationsService.enqueueTripKeyChanges(trip, result.before));
    }
    await this.safelyNotify(() => this.notificationsService.enqueueOrganizerEvent({
      type: apply ? "source_revision_applied" : "source_revision_dismissed",
      recipientUserIds: [actor.id],
      organizerId: result.organizerId,
      tripId: result.tripId,
      critical: false,
      deduplicationKey: `source-review:${id}:${version}:${apply}`,
    }));
    return { id, tripId: result.tripId, applied: apply };
  }

  private async safelyNotify(operation: () => Promise<void>): Promise<void> {
    try { await operation(); } catch (error) {
      console.error(JSON.stringify({ level: "error", event: "notification.enqueue_failed", message: describeError(error) }));
    }
  }

  private async attachCover(tripId: string, coverUrl: string | null): Promise<void> {
    if (!coverUrl) return;
    try {
      const image = await this.gateway.downloadImage(coverUrl);
      if (!image) return;
      await this.tripsService.setImportedCoverImage(tripId, {
        originalname: "telegram-cover",
        mimetype: image.contentType,
        size: image.buffer.byteLength,
        buffer: image.buffer,
      });
    } catch (error) {
      // A trip without a cover is still worth reviewing.
      console.warn(`[BikeTrips] Could not import cover for trip ${tripId}`, error);
    }
  }

  private async finish(
    record: ImportedPostEntity,
    textHash: string,
    state: Pick<ImportedPostEntity, "status" | "skipReason">,
    outcome?: PostOutcome,
  ): Promise<PostOutcome> {
    Object.assign(record, state, { textHash });
    await this.postsRepository.save(record);
    if (outcome) return outcome;
    return state.status === "error" ? "errors" : state.status === "skipped" ? "skipped" : "updated";
  }
}

function emptyResult(): ImportRunResult {
  return { created: 0, updated: 0, cancelled: 0, skipped: 0, unchanged: 0, errors: 0 };
}

/** The first line of a post without the link targets the preview parser appends. */
function excerptOf(text: string): string {
  const firstLine = text.split("\n").find((line) => line.trim()) ?? "";
  return firstLine
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<\/?[bius]>/g, "")
    .replace(/\s*\[(?:https?:\/\/|\?q=)[^\]]*\]/g, "")
    .trim()
    .slice(0, 120);
}

function hashText(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Postgres unique_violation, e.g. from the trips.source_url backstop index. */
function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: string }).code === "23505"
  );
}

export function toImportedTripFields({ draft, missingRequired }: DraftCheck): ImportedTripFields | null {
  if (missingRequired.length > 0 || !draft.startAt || !draft.startLocationName) return null;
  return {
    title: draft.title,
    description: draft.description,
    startAt: new Date(draft.startAt),
    startLocationName: draft.startLocationName,
    startLat: draft.startLat,
    startLng: draft.startLng,
    distanceKm: draft.distanceKm !== null && draft.distanceKm >= 1 ? draft.distanceKm : null,
    paceMin: positiveOrNull(draft.paceMin),
    paceMax: positiveOrNull(draft.paceMax),
    difficulty: draft.difficulty,
    asphaltPercent: draft.asphaltPercent,
    unpavedPercent: draft.unpavedPercent,
    unpavedSurfaceDetails: draft.unpavedSurfaceDetails,
    routeDescription: draft.routeDescription,
    equipmentRequirements: draft.equipmentRequirements,
    rules: draft.rules,
    sourceUrl: draft.sourceUrl,
    externalRegistrationUrl: draft.externalRegistrationUrl,
  };
}

function positiveOrNull(value: number | null): number | null {
  return value !== null && value >= 1 ? value : null;
}

/** What the moderator should double-check, shown in the moderation queue. */
export function buildModerationNote(
  source: Pick<ImportSourceEntity, "handle">,
  extraction: PostExtraction,
  { unknownFields, warnings }: DraftCheck,
): string {
  const lines = [`Импорт из @${source.handle}, уверенность модели: ${extraction.confidence}.`];
  if (unknownFields.length > 0) {
    lines.push(`Не указано: ${unknownFields.map((field) => unknownFieldLabels[field] ?? field).join(", ")}.`);
  }
  lines.push(...warnings.map((warning) => `${warning}.`));
  if (extraction.notes) lines.push(`Заметки: ${extraction.notes}`);
  return lines.join("\n");
}


function serializeSourceRevision(fields: ImportedTripFields): Record<string, unknown> {
  return { ...fields, kind: "trip", startAt: fields.startAt.toISOString() };
}

function deserializeSourceRevision(revision: Record<string, unknown>): ImportedTripFields {
  if (typeof revision.startAt !== "string") throw new BadRequestException("Invalid source revision");
  return { ...revision, startAt: new Date(revision.startAt) } as unknown as ImportedTripFields;
}
