import { BadRequestException, Header, Query, NotFoundException, Body, Controller, Get, Inject, Param, ParseUUIDPipe, Post, Req, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { analyticsPeriods } from "@biketrips/domain";
import { readAnalytics } from "./analytics.js";
import type { AttributionOption, ImportRegistry, RegistryReview } from "@biketrips/domain";
import { InjectDataSource } from "@nestjs/typeorm";
import { IsString, MinLength } from "class-validator";
import { DataSource } from "typeorm";

import { JwtAuthGuard } from "../auth/jwt-auth.guard.js";
import { AdminGuard } from "../auth/access.guards.js";
import { ImportedOrganizerResolverService } from "../organizers/imported-organizer-resolver.service.js";
import {
  collectRegistrationUrls,
  pickEditorPost,
  readPostAttribution,
} from "../trip-imports/attribution-editor.js";
import type { TripEntity } from "../../infrastructure/database/entities/trip.entity.js";
import { TripsService } from "../trips/trips.service.js";
import { serializeTripDetail } from "../trips/trips.serializer.js";

class ModerationCommentDto {
  @IsString()
  @MinLength(1)
  comment!: string;
}

@ApiTags("admin")
@Controller("admin")
export class AdminController {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(TripsService) private readonly tripsService: TripsService,
    @Inject(ImportedOrganizerResolverService)
    private readonly organizerResolver: ImportedOrganizerResolverService,
  ) {}

  @Get("health")
  @UseGuards(JwtAuthGuard, AdminGuard)
  @ApiBearerAuth()
  async health() {
    return {
      status: "ok",
      database: this.dataSource.isInitialized ? "connected" : "disconnected",
    };
  }

  @Get("analytics")
  @UseGuards(JwtAuthGuard, AdminGuard)
  @ApiBearerAuth()
  @Header("Cache-Control", "private, no-store")
  async analytics(@Query("days") days: string = "30") {
    const period = analyticsPeriods.find(value => String(value) === days);
    if (!period) throw new BadRequestException("Unsupported reporting period");
    return readAnalytics(this.dataSource, period);
  }

  @Get("import-registry")
  @UseGuards(JwtAuthGuard, AdminGuard)
  @ApiBearerAuth()
  async registry(): Promise<ImportRegistry> {
    // The index excludes original post text, participants and private contacts.
    const trips = await this.dataSource.query(`
      SELECT t.id, t.title, t.start_at AS "startAt", t.status, t.organizer_id AS "organizerId",
        o.display_name AS organizer, t.source_url AS "sourceUrl", t.management_mode='organizer' AS managed,
        COALESCE(p.attribution_status,'unknown') AS attribution, p.id IS NULL AS "missingPost",
        COALESCE(p.organizer_resolution->'reasons','[]'::jsonb) ||
          CASE WHEN p.attribution_reviewed_at IS NULL AND EXISTS (
            SELECT 1 FROM jsonb_array_elements_text(
              CASE WHEN jsonb_typeof(p.extraction->'trip'->'leaderUsernames')='array'
                   THEN p.extraction->'trip'->'leaderUsernames'
                   WHEN jsonb_typeof(p.extraction->'leaderUsernames')='array'
                   THEN p.extraction->'leaderUsernames' ELSE '[]'::jsonb END
            ) AS legacy(handle)
            WHERE NULLIF(trim(legacy.handle),'') IS NOT NULL AND NOT EXISTS (
              SELECT 1 FROM trip_leaders l JOIN organizers person ON person.id=l.person_organizer_id
              WHERE l.trip_id=t.id AND l.status='active' AND person.kind='person'
                AND lower(person.telegram_username)=lower(ltrim(trim(legacy.handle),'@'))
            )
          ) THEN '["legacy_unmatched_leader"]'::jsonb ELSE '[]'::jsonb END AS reasons,
        EXISTS(SELECT 1 FROM imported_posts u WHERE u.trip_id=t.id AND NOT u.secondary AND u.source_revision IS NOT NULL) AS pending,
        ARRAY(SELECT person.display_name FROM trip_leaders l JOIN organizers person ON person.id=l.person_organizer_id
          WHERE l.trip_id=t.id AND l.status='active' AND l.is_public ORDER BY l.is_primary DESC, person.display_name) AS leaders
      FROM trips t LEFT JOIN organizers o ON o.id=t.organizer_id
      LEFT JOIN LATERAL (SELECT * FROM imported_posts i WHERE i.trip_id=t.id AND NOT i.secondary
        ORDER BY (i.extraction IS NOT NULL) DESC, (i.source_id=t.import_source_id) DESC, i.posted_at DESC, i.id DESC LIMIT 1) p ON true
      WHERE t.source='telegram_import' ORDER BY pending DESC, t.start_at DESC, t.id`);
    const profiles = await this.dataSource.query(`
      SELECT o.id, o.public_slug AS slug, o.display_name AS name, o.kind, o.is_claimed AS claimed, o.telegram_username AS handle, c.name AS city,
        (SELECT count(*)::int FROM trips t WHERE t.organizer_id=o.id) AS trips,
        (SELECT count(*)::int FROM trip_leaders l WHERE l.person_organizer_id=o.id AND l.status='active') AS leads,
        (SELECT count(*)::int FROM organizer_claim_requests r WHERE r.organizer_id=o.id AND r.status='pending'
          AND NOT (r.evidence @> '{"accessRequest":true}'::jsonb)) AS requests
      FROM organizers o LEFT JOIN cities c ON c.id=o.city_id
      WHERE o.kind IN ('club','person') AND o.archived_at IS NULL AND o.merged_into_organizer_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM import_sources s WHERE s.fallback_organizer_id=o.id)
      ORDER BY requests DESC, o.display_name, o.id`);
    return { trips, profiles };
  }

  @Get("import-registry/:id")
  @UseGuards(JwtAuthGuard, AdminGuard)
  @ApiBearerAuth()
  async registryReview(
    @Param("id", ParseUUIDPipe) id: string,
    @Req() request: { user: { id: string; role: "admin" } },
  ): Promise<RegistryReview> {
    const { trip, access } = await this.tripsService.getVisibleBySlugOrId(id, request.user);
    if (trip.source !== "telegram_import") throw new NotFoundException();
    const post = pickEditorPost(trip) ?? trip.importedPosts?.find(post => !post.secondary);
    const reasons = post?.organizerResolution?.reasons;
    return {
      trip: serializeTripDetail(trip, {
        viewerCapabilities: access,
        includeImportSource: true,
        attributionEditor: access.canEditTrip && trip.managementMode === "platform" ? await this.buildAttributionEditor(trip, true) : null,
      }),
      text: post?.text ?? null,
      reasons: Array.isArray(reasons) ? reasons.filter(item => typeof item === "string") : [],
    };
  }

  @Get("trips/moderation")
  @UseGuards(JwtAuthGuard, AdminGuard)
  @ApiBearerAuth()
  async listModerationQueue() {
    const trips = await this.tripsService.listModerationQueue();
    return Promise.all(trips.map(async (trip) =>
      serializeTripDetail(trip, {
        includePendingRevision: true,
        participantContacts: { all: true },
        includeOrganizerTelegram: true,
        includeImportSource: true,
        attributionEditor: await this.buildAttributionEditor(trip),
      }),
    ));
  }

  /** Acting parties the post names, so a moderator can correct them without leaving the queue. */
  private async buildAttributionEditor(trip: TripEntity, allowEmpty = false) {
    if (trip.source === "native") return null;
    if (trip.managementMode === "organizer") return null;
    const post = pickEditorPost(trip) ?? (allowEmpty ? trip.importedPosts?.find(post => !post.secondary) : null);
    if (!post) return null;
    const attribution = readPostAttribution(post) ?? (allowEmpty
      ? { organizations: [], people: [], contacts: [], sourceUsage: "unknown" as const } : null);
    if (!attribution) return null;
    const options = await this.organizerResolver.describeAttributionOptions(
      attribution, trip.cityId, trip.importSource,
    );
    return {
      postId: post.id,
      version: post.updatedAt.toISOString() + "/" + trip.updatedAt.toISOString(),
      status: post.attributionStatus ?? "unknown",
      reviewedAt: post.attributionReviewedAt?.toISOString() ?? null,
      options: [...options, ...this.currentAssignments(trip, options)],
      registrationUrls: collectRegistrationUrls(attribution, trip.externalRegistrationUrl),
    };
  }

  /**
   * Assignments the post's own list cannot represent — a profile matched by neither handle
   * nor alias. They are offered as themselves, so saving the form untouched keeps them.
   */
  private currentAssignments(trip: TripEntity, options: AttributionOption[]): AttributionOption[] {
    const known = new Set(options.map((option) => option.organizerId).filter(Boolean));
    const extra: AttributionOption[] = [];
    const add = (profile: { id: string; publicSlug?: string | null; displayName: string; kind: string } | null | undefined) => {
      if (!profile || profile.id === trip.importSource?.fallbackOrganizerId || known.has(profile.id) || profile.kind === "channel") return;
      known.add(profile.id);
      extra.push({
        ref: `profile:${profile.id}`,
        kind: profile.kind === "club" ? "club" : "person",
        displayName: profile.displayName,
        telegram: null,
        role: "assigned",
        isContact: false,
        organizerId: profile.id,
        organizerSlug: profile.publicSlug ?? undefined,
      });
    };
    add(trip.organizer);
    for (const leader of trip.leaders ?? []) {
      if (leader.status === "active") add(leader.personOrganizer);
    }
    return extra;
  }

  @Post("trips/:id/approve")
  @UseGuards(JwtAuthGuard, AdminGuard)
  @ApiBearerAuth()
  async approve(
    @Param("id") id: string,
    @Req() request: { user: { id: string; role: "admin" } },
  ) {
    return serializeTripDetail(
      await this.tripsService.moderate(id, "approve", undefined, request.user),
    );
  }

  @Post("trips/:id/request-changes")
  @UseGuards(JwtAuthGuard, AdminGuard)
  @ApiBearerAuth()
  async requestChanges(
    @Param("id") id: string,
    @Body() body: ModerationCommentDto,
    @Req() request: { user: { id: string; role: "admin" } },
  ) {
    return serializeTripDetail(
      await this.tripsService.moderate(id, "request_changes", body.comment, request.user),
      { includePendingRevision: true },
    );
  }

  @Post("trips/:id/reject")
  @UseGuards(JwtAuthGuard, AdminGuard)
  @ApiBearerAuth()
  async reject(
    @Param("id") id: string,
    @Body() body: ModerationCommentDto,
    @Req() request: { user: { id: string; role: "admin" } },
  ) {
    return serializeTripDetail(
      await this.tripsService.moderate(id, "reject", body.comment, request.user),
    );
  }
}
