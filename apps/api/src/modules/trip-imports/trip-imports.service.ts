import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { InjectDataSource, InjectRepository } from "@nestjs/typeorm";
import { isPastTrip } from "@biketrips/domain";
import type { ImportRunResult, ImportSourceSummary, ManualAttributionInput, SourceRevisionPreview, OrganizerResolution } from "@biketrips/domain";
import { matchRide, type ExistingRide } from "./duplicate-match.js";
import { DataSource, In, Repository, type EntityManager } from "typeorm";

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
import { transferClubImports } from "../organizers/club-import-transfer.js";
import { refreshImportedLeaders } from "../organizers/imported-leader-snapshot.js";
import { ImportedOrganizerResolverService } from "../organizers/imported-organizer-resolver.service.js";
import { compareImportGroups, importGroups } from "../trips/import-field-groups.js";
import { TripsService, type ImportedTripFields, type ImportedTripTarget } from "../trips/trips.service.js";
import { legacyProposal, snapshot, toImportedTripFields } from "./import-snapshot.js";
export { toImportedTripFields } from "./import-snapshot.js";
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

  async reconcileClubImports() {
    return this.dataSource.transaction(manager => transferClubImports(manager, {}));
  }

  async runEnabledSources(defaultIntervalMs: number): Promise<ImportRunResult> {
    const sources = await this.sourcesRepository.find({ where: { enabled: true } });
    const total = emptyResult();
    for (const source of sources) {
      if (!isDue(source, defaultIntervalMs)) continue;
      const result = await this.runSource(source, defaultIntervalMs);
      for (const key of Object.keys(total) as PostOutcome[]) total[key] += result[key];
    }
    return total;
  }

  async runSourceById(id: string): Promise<ImportRunResult> {
    const source = await this.sourcesRepository.findOne({ where: { id } });
    if (!source) throw new NotFoundException("Import source not found");
    return this.runSource(source);
  }

  async runSource(source: ImportSourceEntity, scheduledIntervalMs?: number): Promise<ImportRunResult> {
    // Two runs of the same source race and create duplicate trips: both read the
    // post record before either saves it. A Postgres advisory lock covers every
    // entry point (scheduler, admin button, a second API process), unlike an
    // in-memory flag. The lock lives on this query runner's connection.
    const lockRunner = this.dataSource.createQueryRunner();
    await lockRunner.connect();
    // All channels share a ride identity space. Serialize scheduled and manual imports.
    const lockKey = "trip-import:all-sources";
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

      // A scheduled list may be stale after processing another channel.
      const current = await this.sourcesRepository.findOneOrFail({ where: { id: source.id } });
      Object.assign(source, current);
      if (scheduledIntervalMs !== undefined && !isDue(source, scheduledIntervalMs)) return emptyResult();
      const result = emptyResult();
      try {
        const posts = await this.gateway.fetchPosts(source.handle, postsPerRun);
        // Take one settings snapshot per channel run. Already linked trips keep their own sync modes.
        const [settings] = source.attributionMode === "own_club" && source.defaultOrganizerId
          ? await this.dataSource.query(`
              SELECT cfg.publication_mode, (
                SELECT max(created_at) FROM audit_events WHERE organizer_id = cfg.club_id
                  AND target_id = cfg.source_id::text AND action = 'import.channel_enabled'
              ) AS resumed_at FROM club_import_settings cfg
              JOIN club_import_channels ch USING (source_id, club_id)
              WHERE cfg.source_id = $1 AND cfg.club_id = $2 AND ch.decision = 'eligible'
            `, [source.id, source.defaultOrganizerId])
          : [];
        // Oldest first, so a cancellation edit is applied after the trip it cancels exists.
        for (const post of [...posts].sort((a, b) => a.messageId - b.messageId)) {
          const skipNew = settings?.publication_mode === "manual" ||
            Boolean(settings?.resumed_at && new Date(post.postedAt) < settings.resumed_at);
          result[await this.importPost(source, post, skipNew)] += 1;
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
      relations: { city: true, defaultOrganizer: true },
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
          version: source.updatedAt.toISOString(),
          attributionMode: source.attributionMode,
          defaultOrganizerId: source.defaultOrganizerId,
          clubName: source.defaultOrganizer?.displayName ?? null,
          cityId: source.cityId,
          intervalMinutes: source.intervalMinutes,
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
    skipNew: boolean,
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
      if (post.forwardedFrom && !record.forwardedFrom) {
        await this.postsRepository.update(record.id, { forwardedFrom: post.forwardedFrom });
      }
      return "unchanged";
    }

    record.forwardedFrom = post.forwardedFrom;
    record.candidateTripId = null;
    Object.assign(record, {
      url: post.url,
      postedAt: new Date(post.postedAt),
      text: post.text,
      coverUrl: post.coverUrl,
    });

    if (skipNew && !record.tripId && !record.matchInfo) {
      return this.finish(record, textHash, { status: "skipped", skipReason: "Клуб публикует поездки самостоятельно" });
    }

    if (record.secondary && record.tripId) {
      return this.finish(record, textHash, { status: "imported", skipReason: "Репост изменился · сверьте с первоисточником" }, "updated");
    }

    // A stale cancellation must not remain actionable. Keep unresolved fields if extraction fails.
    if (record.tripId && record.sourceRevision?.kind !== "trip") {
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
      const response = await this.gateway.extract(post);
      extraction = response.extraction;
      if (extraction && response.model) extraction = Object.assign({}, extraction, { model: response.model });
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

    if (record.tripId) {
      record.sourceRevision = null;
      record.sourceRevisionReceivedAt = null;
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
      resolution = await this.organizerResolver.resolve(source, post.forwardedFrom ? { ...extraction.trip.attribution, sourceUsage: "repost" } : extraction.trip.attribution);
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

    const matched = await this.matchAnnouncement(source, record, fields, textHash);
    if (matched) return matched;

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
    record.sourceSnapshot = snapshot(fields, record, textHash);
    await this.attachCover(trip.id, post.coverUrl);
    record.tripId = trip.id;
    return this.finish(record, textHash, { status: "imported", skipReason: null }, "created");
  }

  private async policy(manager: EntityManager, trip: TripEntity) {
    if (manager.queryRunner?.isTransactionActive) {
      await manager.query("SELECT id FROM import_sources WHERE id = $1 FOR SHARE", [trip.importSourceId]);
      await manager.query("SELECT revision FROM club_import_settings WHERE club_id = $1 AND source_id = $2 FOR SHARE",
        [trip.organizerId, trip.importSourceId]);
    }
    const [policy] = await manager.query(
      "SELECT revision, publication_mode, evidence, can_merge FROM club_import_assessment WHERE trip_id = $1 AND source_id = $2",
      [trip.id, trip.importSourceId],
    );
    return policy;
  }

  private async syncManagedPost(
    record: ImportedPostEntity, textHash: string, post: TelegramChannelPost,
    extraction: PostExtraction, fields: ImportedTripFields,
  ): Promise<PostOutcome> {
    const result = await this.dataSource.transaction(async manager => {
      const current = await manager.getRepository(ImportedPostEntity).createQueryBuilder("post")
        .innerJoinAndSelect("post.trip", "trip")
        .leftJoinAndSelect("trip.routeFiles", "routeFiles")
        .where("post.id = :id AND post.tripId = :tripId AND NOT post.secondary", { id: record.id, tripId: record.tripId })
        .setLock("pessimistic_write", undefined, ["post", "trip"]).getOne();
      if (!current?.trip || current.textHash !== record.textHash || current.trip.managementMode !== "organizer") {
        throw new ConflictException("Связь анонса с поездкой изменилась");
      }
      const trip = current.trip;
      const before = snapshotTripKeyFields(trip);
      const next = snapshot(fields, record, textHash);
      const previous = current.sourceSnapshot;
      const assessment = await this.policy(manager, trip);
      const candidate = extraction.trip!;
      const check = buildTripDraft(post, candidate);
      const priorTrip = current.extraction?.trip as { attribution?: unknown } | undefined;
      const canSync = trip.sourceSyncMode === "automatic" && assessment?.can_merge && previous &&
        !post.forwardedFrom && current.url === post.url && extraction.confidence === "high" &&
        candidate.attribution.sourceUsage === "own_announcement" && !check.warnings.length &&
        isDeepStrictEqual(previous.attribution ?? priorTrip?.attribution, candidate.attribution) &&
        !extraction.notes && !candidate.isPaid && !candidate.endDate;
      const applied: string[] = [];
      let review = true;
      if (canSync && previous) {
        const baseline = this.tripsService.mapImportedFields(deserializeSourceRevision(previous));
        const incoming = this.tripsService.mapImportedFields(fields);
        const changes = compareImportGroups(trip, incoming, baseline, true);
        const merged: Record<string, unknown> = { ...next };
        const pending = new Set<string>();
        // Keep the entire old group as the comparison base until a decision is made.
        // The raw description can repeat a disputed time, location or registration link.
        const groups = [...new Set(changes.map(change => change.group))].filter(group => group !== "description");
        if (changes.some(change => change.group === "description")) groups.push("description");
        for (const group of groups) {
          const members = changes.filter(change => change.group === group);
          const patch = Object.fromEntries(members.map(change => [change.field, change.value]));
          if (group === "registration" || (group === "description" && pending.size) ||
              members.some(change => change.conflict || change.clearsValue) ||
              !this.tripsService.validImportedCard({ ...trip, ...patch })) {
            pending.add(group);
            for (const field of importGroups[group as keyof typeof importGroups]) merged[field] = previous[field];
          } else {
            Object.assign(trip, patch);
            applied.push(...Object.keys(patch));
          }
        }
        review = pending.size > 0;
        current.sourceSnapshot = merged;
        if (applied.length) await manager.save(TripEntity, trip);
        await AuditService.record(manager, {
          actorUserId: null, organizerId: trip.organizerId, tripId: trip.id, action: "import.auto_updated",
          targetType: "imported_post", targetId: current.id,
          metadata: { changedFields: applied, requiresManualReview: review },
        });
      }
      Object.assign(current, {
        text: post.text, textHash, extraction: record.extraction, extractedAt: record.extractedAt,
        kind: record.kind, coverUrl: record.coverUrl, forwardedFrom: record.forwardedFrom,
        status: "imported", skipReason: review ? "Новая версия источника ожидает проверки" : null,
        sourceRevision: review ? next : null, sourceRevisionReceivedAt: review ? new Date() : null,
      });
      await manager.save(ImportedPostEntity, current);
      return { changed: applied.length > 0, trip, before };
    });
    if (result.changed) await this.safelyNotify(() => this.notificationsService.enqueueTripKeyChanges(result.trip, result.before));
    return result.changed ? "updated" : "unchanged";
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
    if (current.managementMode === "organizer" && current.sourceSyncMode === "automatic") {
      return this.syncManagedPost(record, textHash, post, extraction, fields);
    }
    if (current.managementMode === "organizer" || current.sourceSyncMode === "compare") {
      this.setSourceRevision(record, snapshot(fields, record, textHash));
      return this.finish(record, textHash, { status: "imported", skipReason: "Новая версия источника ожидает проверки" }, "unchanged");
    }
    const check = buildTripDraft(post, extraction.trip!);
    const source = await this.sourcesRepository.findOneOrFail({ where: { id: record.sourceId } });
    let resolution: OrganizerResolution;
    try {
      resolution = await this.organizerResolver.resolve(source, post.forwardedFrom ? { ...extraction.trip!.attribution, sourceUsage: "repost" } : extraction.trip!.attribution);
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
      this.setSourceRevision(record, snapshot(fields, record, textHash));
    } else if (outcome !== "ignored") {
      record.sourceSnapshot = snapshot(fields, record, textHash);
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
      if (post?.secondary) throw new ConflictException("Выберите основной пост");
      if (!post?.tripId || !post.trip) throw new NotFoundException("Imported trip post not found");
      if (isPastTrip(post.trip)) throw new ConflictException("Поездка уже прошла");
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
      post.trip.sourceSyncMode = "compare";
      await manager.save(TripEntity, post.trip);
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
      if (post?.secondary) throw new ConflictException("Выберите основной пост");
      if (!post?.trip) throw new NotFoundException("Анонс не найден");
      const trip = post.trip;
      if (isPastTrip(trip)) throw new ConflictException("Поездка уже прошла");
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
      const source = await manager.findOneBy(ImportSourceEntity, { id: post.sourceId });
      const selected = new Map<string, OrganizerEntity>();
      for (const ref of new Set([input.organizerRef, ...(input.leaderRefs ?? [])])) {
        if (ref) selected.set(ref, await resolver.profileForOption(attribution, ref, trip.cityId, source));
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

  private async preview(post: ImportedPostEntity, trip: TripEntity, manager: EntityManager): Promise<SourceRevisionPreview> {
    const policy = await this.policy(manager, trip);
    const restore = !post.sourceRevision && Boolean(post.sourceSnapshot);
    const revision = post.sourceRevision ?? post.sourceSnapshot ?? legacyProposal(post);
    if (!revision || (!post.sourceRevision && (trip.managementMode !== "organizer" || trip.status !== "published"))) {
      throw new NotFoundException("Нет версии для сравнения");
    }
    const kind = revision.kind === "trip" || revision.kind === "cancellation" ? revision.kind : "unrecognized";
    const fields = kind === "trip" ? deserializeSourceRevision(revision) : null;
    const baseline = !restore && post.sourceSnapshot ? deserializeSourceRevision(post.sourceSnapshot) : undefined;
    const changes = fields ? this.tripsService.previewManagedSourceChanges(trip, fields, baseline) : [];
    if (restore && !changes.length) throw new NotFoundException("Нет ручных изменений");
    const version = hashText(JSON.stringify([policy, restore, post.textHash, post.sourceSnapshot, post.updatedAt, post.id, post.sourceRevisionReceivedAt, revision, post.status, trip.sourceSyncMode, trip.updatedAt,
      trip.status, trip.managementMode, trip.organizerId, changes]));
    const active = ["published", "pending_review"].includes(trip.status) && trip.startAt.getTime() > Date.now();
    const comparable = trip.sourceSyncMode === "compare" || (trip.managementMode === "organizer" && trip.sourceSyncMode === "automatic");
    const moderation = trip.moderationStatus === "pending_review" || trip.pendingRevision || trip.pendingCoverStorageKey;
    const canApply = comparable && active && post.status !== "error" && !moderation && (kind === "cancellation" ||
      (!!fields && fields.startAt.getTime() > Date.now() && changes.length > 0));
    return { version, kind, changes, canApply, restore,
      blocked: post.status === "error" ? "extraction" as const :
        moderation ? "moderation" as const : undefined,
    };
  }

  async previewSourceRevision(id: string, actor: { id: string; role: "user" | "admin" }) {
    await this.tripsService.assertCanReviewSourceRevision(id, actor);
    const post = await this.postsRepository.createQueryBuilder("post")
      .innerJoinAndSelect("post.trip", "trip")
      .where("post.tripId = :id AND post.secondary = false", { id })
      .orderBy("post.sourceRevisionReceivedAt", "DESC", "NULLS LAST").addOrderBy("post.id", "DESC").getOne();
    if (!post?.trip) throw new NotFoundException("Изменения уже обработаны");
    return this.preview(post, post.trip, this.dataSource.manager);
  }

  async reviewSourceRevision(
    id: string,
    apply: boolean,
    actor: { id: string; role: "user" | "admin" },
    version: string,
    groups?: string[],
  ) {
    const result = await this.dataSource.transaction(async (manager) => {
      const post = await manager.getRepository(ImportedPostEntity).createQueryBuilder("post")
        .innerJoinAndSelect("post.trip", "trip")
        .leftJoinAndSelect("trip.routeFiles", "routeFiles")
        .where("post.tripId = :id AND post.secondary = false", { id })
        .orderBy("post.sourceRevisionReceivedAt", "DESC", "NULLS LAST").addOrderBy("post.id", "DESC")
        .setLock("pessimistic_write", undefined, ["post", "trip"])
        .getOne();
      if (!post?.tripId || !post.trip) throw new NotFoundException("Source revision not found");
      await this.tripsService.assertCanReviewSourceRevision(post.tripId, actor);
      const preview = await this.preview(post, post.trip, manager);
      const revision = post.sourceRevision ?? post.sourceSnapshot ?? legacyProposal(post);
      if (!revision || (preview.restore && (!apply || !groups?.length))) {
        throw new BadRequestException("Выберите поля для восстановления");
      }
      if (preview.version !== version) throw new ConflictException("Данные изменились. Сравните новую версию ещё раз.");
      if (preview.blocked) throw new ConflictException("Дождитесь проверки анонса или решения модератора");
      const available = new Set(preview.changes.map(change => change.group));
      if (apply && preview.kind === "trip" && groups && (!groups.length || groups.some(group => !available.has(group)))) {
        throw new BadRequestException("Выберите изменения из текущего анонса");
      }
      const selected = preview.changes.filter(change => apply && (groups ? groups.includes(change.group) : change.group !== "registration"));
      if (selected.some(change => change.group === "registration") && actor.role !== "admin") {
        const [membership] = await manager.query(
          "SELECT role FROM organizer_memberships WHERE user_id = $1 AND organizer_id = $2 AND status = 'active' FOR SHARE",
          [actor.id, post.trip.organizerId],
        );
        if (!membership || !["owner", "admin"].includes(membership.role)) {
          throw new ForbiddenException("Ссылку подтверждает владелец или администратор клуба");
        }
      }
      const before = snapshotTripKeyFields(post.trip);
      let updated: TripEntity | undefined;
      if (apply && preview.kind === "trip" && !selected.length) throw new BadRequestException("Выберите поля для обновления");
      if (apply && !preview.canApply) throw new BadRequestException("Эту версию нельзя применить автоматически");
      if (apply) {
        if (revision.kind === "cancellation") {
          updated = await this.tripsService.transition(post.tripId, "cancelled", actor, manager);
        } else if (revision.kind === "trip") {
          updated = await this.tripsService.applyManagedSourceRevision(
            post.tripId,
            deserializeSourceRevision(revision),
            actor,
            manager,
            selected.map(change => change.field),
          );
        } else {
          throw new BadRequestException("This source revision cannot be applied automatically");
        }
      }
      // Dismissed groups keep their local values until the source actually changes them again.
      if (revision.kind === "trip") {
        // The difference between the accepted base and the card is the durable manual override.
        post.sourceSnapshot = {
          ...revision,
          // Reviewing ride details does not approve an attribution change.
          attribution: post.sourceSnapshot?.attribution ?? revision.attribution,
        };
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
        metadata: { method: preview.restore ? "restore" : preview.kind, changedFields: selected.map(change => change.field) },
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

  private async matchAnnouncement(source: ImportSourceEntity, post: ImportedPostEntity, fields: ImportedTripFields, textHash: string): Promise<PostOutcome | null> {
    const rides: (ExistingRide & { incomingKind: string })[] = await this.dataSource.query(`
      SELECT t.id, p.url, p.posted_at AS "postedAt", p.forwarded_from->>'url' AS origin, p.text,
        t.start_location_name AS location, t.start_at AS start, t.distance_km AS distance, t.title,
        CASE WHEN p.attribution_status='resolved' OR p.organizer_resolution->'reasons' ? 'aggregator_organizer_requires_review'
          THEN t.organizer_id END AS club,
        ARRAY(SELECT person_organizer_id FROM trip_leaders WHERE trip_id=t.id AND status='active') AS leaders,
        t.pace_min AS "paceMin", t.pace_max AS "paceMax",
        o.kind AS "organizerKind", incoming.kind AS "incomingKind",
        p.extraction#>>'{trip,attribution,sourceUsage}' AS "sourceUsage",
        p.attribution_status AS "attributionStatus",
        (p.organizer_resolution->'reasons' ?| ARRAY['aggregator_organizer_requires_review','legacy_explicit_attribution'])
          AS provisional,
        s.attribution_mode AS mode, t.status, p.extraction#>>'{trip,routeUrl}' AS route,
        (t.management_mode='organizer' OR t.source_sync_mode='compare' OR p.attribution_reviewed_at IS NOT NULL
          OR p.source_revision IS NOT NULL OR t.pending_revision IS NOT NULL OR p.match_info->>'actor' IS NOT NULL) AS locked
      FROM trips t JOIN imported_posts p ON p.trip_id=t.id AND NOT p.secondary
      JOIN import_sources s ON s.id=p.source_id
      LEFT JOIN organizers o ON o.id=t.organizer_id
      LEFT JOIN organizers incoming ON incoming.id=$5
      WHERE t.source='telegram_import' AND t.city_id=$1 AND t.status IN ('published','pending_review','cancelled')
        AND (abs(extract(epoch from (t.start_at - $2::timestamptz))) < 10800
          OR lower(p.url)=lower($3) OR lower(p.forwarded_from->>'url') IN (lower($4),lower($3)))
      ORDER BY t.id`, [source.cityId, fields.startAt, post.forwardedFrom?.url ?? null, post.url, post.organizerResolution?.organizerId ?? null]);
    const candidates = rides.flatMap(ride => {
      const match = matchRide(post, fields, ride, source.attributionMode, ride.incomingKind);
      return match ? [{ride, ...match}] : [];
    }).sort((a,b) => Number(b.forwarded)-Number(a.forwarded) || Number(b.exact)-Number(a.exact) || b.evidence-a.evidence);
    const best = candidates[0];
    if (!best) return null;
    post.textHash = textHash;
    post.matchInfo = { reasons: best.reasons, target: best.ride.id, fields: serializeSourceRevision(fields) };
    if (!best.automatic || candidates.length > 1) {
      post.candidateTripId = best.ride.id;
      return this.finish(post, textHash, { status: "skipped", skipReason: "Возможный дубль · проверьте в модерации" });
    }
    await this.dataSource.transaction(manager => this.linkPost(manager, post, best.ride.id, best.promote ? "primary" : "copy"));
    return "updated";
  }

  async listDuplicates() {
    return this.dataSource.query(`
      SELECT p.id, t.title, t.start_at AS "startAt", t.start_location_name AS location,
        t.source_url AS url, o.display_name AS organizer, p.url AS "incomingUrl", t.distance_km AS distance, p.match_info->'fields'->>'distanceKm' AS "incomingDistance",
        ARRAY(SELECT person.display_name FROM trip_leaders l JOIN organizers person ON person.id=l.person_organizer_id
          WHERE l.trip_id=t.id AND l.status='active' AND l.is_public ORDER BY l.is_primary DESC, person.display_name) AS leaders,
        ARRAY(SELECT person.display_name FROM jsonb_array_elements_text(p.organizer_resolution->'leaderPersonOrganizerIds') h
          JOIN organizers person ON person.id::text=h.value ORDER BY person.display_name) AS "incomingLeaders",
        p.match_info->'fields'->>'title' AS "incomingTitle", p.match_info->'fields'->>'startAt' AS "incomingStart",
        p.match_info->'fields'->>'startLocationName' AS "incomingLocation", n.display_name AS "incomingOrganizer",
        p.match_info->'reasons' AS reasons,
        (t.management_mode='platform' AND t.source_sync_mode='automatic' AND t.pending_revision IS NULL
          AND t.status IN ('published','pending_review') AND NOT EXISTS
          (SELECT FROM imported_posts a WHERE a.trip_id=t.id AND NOT a.secondary AND (a.attribution_reviewed_at IS NOT NULL OR a.source_revision IS NOT NULL))) AS "canPromote",
        EXTRACT(epoch FROM p.updated_at)::text || '/' || EXTRACT(epoch FROM t.updated_at)::text AS version
      FROM imported_posts p JOIN trips t ON t.id=p.candidate_trip_id
      LEFT JOIN organizers o ON o.id=t.organizer_id AND o.kind<>'channel' AND NOT EXISTS (SELECT FROM import_sources WHERE fallback_organizer_id=o.id)
      LEFT JOIN organizers n ON n.id::text=p.organizer_resolution->>'organizerId' AND n.kind<>'channel'
        AND NOT EXISTS (SELECT FROM import_sources WHERE fallback_organizer_id=n.id)
      ORDER BY t.start_at`);
  }

  async decideDuplicate(id: string, version: string, decision: string, actor: string) {
    if (!["copy","primary","separate"].includes(decision)) throw new BadRequestException("Неизвестное решение");
    return this.dataSource.transaction(async manager => {
      const [gate] = await manager.query("SELECT pg_try_advisory_xact_lock(hashtext($1)) AS locked", ["trip-import:all-sources"]);
      if (!gate.locked) throw new ConflictException("Идёт импорт. Повторите после его завершения");
      const [current] = await manager.query(`
        SELECT p.id FROM imported_posts p JOIN trips t ON t.id=p.candidate_trip_id
        WHERE p.id=$1 AND (EXTRACT(epoch FROM p.updated_at)::text || '/' || EXTRACT(epoch FROM t.updated_at)::text)=$2
        FOR UPDATE OF p,t`, [id, version]);
      if (!current) throw new ConflictException("Данные изменились. Обновите страницу");
      const post = await manager.findOneByOrFail(ImportedPostEntity, { id });
      await this.linkPost(manager, post, post.candidateTripId!, decision, actor);
      return { tripId: post.tripId };
    });
  }

  private async linkPost(manager: EntityManager, post: ImportedPostEntity, target: string, decision: string, actor?: string) {
    const trip = await manager.findOneOrFail(TripEntity, { where: { id: target }, lock: { mode: "pessimistic_write" } });
    const resolution = post.organizerResolution as unknown as OrganizerResolution;
    const fields = deserializeSourceRevision(post.matchInfo!.fields!);
    const source = await manager.findOneByOrFail(ImportSourceEntity, { id: post.sourceId });
    post.tripId = target;
    post.candidateTripId = null;
    post.secondary = decision === "copy";
    if (!post.secondary) post.sourceSnapshot = snapshot(fields, post, post.textHash);
    if (decision === "separate") {
      const saved = await this.tripsService.createImported(fields, this.importTarget(source, resolution, "Отдельная поездка"), manager);
      post.tripId = saved.id;
    }
    if (decision === "primary") {
      const previous = await manager.find(ImportedPostEntity, { where: { tripId: target, secondary: false } });
      if (isPastTrip(trip) || trip.managementMode !== "platform" || trip.sourceSyncMode !== "automatic" || trip.pendingRevision ||
          !["published","pending_review"].includes(trip.status) ||
          previous.some(p => p.attributionReviewedAt || p.sourceRevision || (!actor && p.matchInfo?.actor))) {
        throw new ConflictException("Сначала проверьте изменения и назначения поездки");
      }
      await manager.update(ImportedPostEntity, { tripId: target }, { secondary: true });
      const mapped = this.tripsService.mapImportedFields(fields);
      if (trip.status === "pending_review") Object.assign(trip, mapped);
      else {
        trip.pendingRevision = { ...mapped, startAt: fields.startAt.toISOString() };
        trip.moderationStatus = "pending_review";
        trip.submittedForReviewAt = new Date();
      }
      trip.moderationComment = "Проверьте данные первоисточника";
      trip.importSourceId = source.id;
      trip.sourceUrl = post.url;
      if (resolution.status === "resolved" || !previous.some(p => p.attributionStatus === "resolved")) {
        trip.organizerId = resolution.organizerId;
        trip.importedOrganizerId = resolution.organizerId;
      }
      if (resolution.leaders.length) {
        await manager.delete(TripLeaderEntity, { tripId: target, source: "telegram_import", canManage: false });
        await this.tripsService.insertImportedLeaders(manager, target, resolution.leaders);
      }
      await manager.save(TripEntity, trip);
    }
    post.matchInfo = { reasons: post.matchInfo!.reasons, decision, actor, target };
    post.status = "imported";
    post.skipReason = post.secondary ? "Дополнительная публикация" : null;
    await manager.save(ImportedPostEntity, post);
    await AuditService.record(manager, {
      actorUserId: actor ?? null, organizerId: null, tripId: post.tripId,
      action: "import.duplicate_decided", targetType: "imported_post", targetId: post.id,
      metadata: { decision, method: actor ? "manual" : "automatic" },
    });
  }

  private async finish(
    record: ImportedPostEntity,
    textHash: string,
    state: Pick<ImportedPostEntity, "status" | "skipReason">,
    outcome?: PostOutcome,
  ): Promise<PostOutcome> {
    Object.assign(record, state, { textHash });
    if (record.tripId && record.updatedAt) {
      // Extraction can take seconds. Never resurrect a decision made while it ran.
      await this.dataSource.transaction(async manager => {
        const current = await manager.findOne(ImportedPostEntity, {
          where: { id: record.id }, lock: { mode: "pessimistic_write" },
        });
        if (!current || current.updatedAt.getTime() !== record.updatedAt.getTime()) {
          throw new ConflictException("Анонс уже изменился. Повторите импорт");
        }
        await manager.save(ImportedPostEntity, record);
      });
    } else {
      await this.postsRepository.save(record);
    }
    if (outcome) return outcome;
    return state.status === "error" ? "errors" : state.status === "skipped" ? "skipped" : "updated";
  }
}

function isDue(source: ImportSourceEntity, defaultIntervalMs: number) {
  const interval = source.intervalMinutes ? source.intervalMinutes * 60_000 : defaultIntervalMs;
  return source.enabled && (!source.lastRunAt || Date.now() - source.lastRunAt.getTime() >= interval);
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
