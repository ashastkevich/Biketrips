import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";
import type { DataSource, Repository } from "typeorm";

import type { ImportSourceEntity } from "../../infrastructure/database/entities/import-source.entity.js";
import type { ImportedPostEntity } from "../../infrastructure/database/entities/imported-post.entity.js";
import type { NotificationsService } from "../notifications/notifications.service.js";
import type { ImportedOrganizerResolverService } from "../organizers/imported-organizer-resolver.service.js";
import type { TripsService } from "../trips/trips.service.js";
import type { TelegramChannelPost } from "./telegram-channel-preview.js";
import type { TripImportGateway } from "./trip-import.gateway.js";
import type { ExtractedTrip, PostExtraction } from "./trip-post-extraction.js";
import { TripImportsService } from "./trip-imports.service.js";

const source = {
  id: "source-1",
  handle: "MskVelo",
  organizerId: "organizer-1",
  cityId: "city-1",
  enabled: true,
  lastRunAt: null,
  lastError: null,
} as ImportSourceEntity;

function createPost(input: Partial<TelegramChannelPost> = {}): TelegramChannelPost {
  return {
    channel: "MskVelo",
    messageId: 19663,
    url: "https://t.me/MskVelo/19663",
    postedAt: "2099-10-20T04:54:41.000Z",
    edited: false,
    text: "21 октября. Докатиста. 35 км",
    hasMedia: true,
    coverUrl: "https://cdn4.telesco.pe/file/cover.jpg",
    authorSignature: null,
    forwardedFrom: null,
    ...input,
  };
}

const trip: ExtractedTrip = {
  title: "Докатиста",
  startDate: "2099-10-21",
  startTime: "19:45",
  endDate: null,
  startLocationName: "МЦК Коптево",
  startLat: null,
  startLng: null,
  finishLocationName: null,
  distanceKm: null,
  paceMinKmh: 16,
  paceMaxKmh: 16,
  asphaltPercent: null,
  unpavedPercent: null,
  unpavedSurfaceDetails: [],
  difficulty: null,
  difficultyIsGuess: false,
  isPaid: false,
  priceText: null,
  minAge: 18,
  attribution: {
    organizations: [{ name: "Vel Chill", role: "organizer", telegram: null, url: null, evidence: "организует Vel Chill", confidence: "high" }],
    people: [{ name: null, telegram: "AndreyEP", role: "leader", evidence: "ведёт @AndreyEP", confidence: "high" }],
    contacts: [],
    sourceUsage: "third_party_announcement",
  },
  registrationUrl: "https://t.me/AndreyEP",
  routeUrl: null,
  routeDescription: null,
  equipmentRequirements: null,
  rules: null,
};

function extraction(input: Partial<PostExtraction> = {}): PostExtraction {
  return {
    schemaVersion: 2,
    kind: "single_trip",
    kindReason: "Анонс одной поездки",
    trip,
    confidence: "high",
    notes: null,
    ...input,
  };
}

function setup(options: { existing?: Partial<ImportedPostEntity>; result?: PostExtraction | null; lockHeld?: boolean } = {}) {
  const saved: ImportedPostEntity[] = [];
  const postsRepository = {
    findOne: vi.fn().mockResolvedValue(options.existing ?? null),
    create: vi.fn((input: Partial<ImportedPostEntity>) => ({ ...input })),
    save: vi.fn(async (record: ImportedPostEntity) => {
      saved.push({ ...record });
      return record;
    }),
  };
  const sourcesRepository = {
    find: vi.fn().mockResolvedValue([source]),
    findOneOrFail: vi.fn().mockResolvedValue(source),
    update: vi.fn(async () => ({ affected: 1 })),
  };
  const tripsService = {
    getBySlugOrId: vi.fn().mockResolvedValue({ managementMode: "platform", sourceSyncMode: "automatic" }),
    createImported: vi.fn().mockResolvedValue({ id: "trip-1" }),
    findImportedBySourceUrl: vi.fn().mockResolvedValue(null),
    updateImported: vi.fn().mockResolvedValue("revision"),
    cancelImported: vi.fn().mockResolvedValue(true),
    setImportedCoverImage: vi.fn().mockResolvedValue(undefined),
  };
  const gateway = {
    fetchPosts: vi.fn().mockResolvedValue([createPost()]),
    extract: vi.fn().mockResolvedValue({
      extraction: options.result === undefined ? extraction() : options.result,
      stopReason: "end_turn",
      usage: { inputTokens: 0, outputTokens: 0 },
      model: "claude-haiku-5-5",
    }),
    downloadImage: vi.fn().mockResolvedValue({ contentType: "image/jpeg", buffer: Buffer.from("jpg") }),
  };
  const notificationsService = { enqueueImportSummary: vi.fn().mockResolvedValue(undefined) };
  const importedOrganizers = { resolve: vi.fn().mockResolvedValue({
    status: "resolved",
    organizerId: "leader-organizer",
    leaderPersonOrganizerIds: ["leader-organizer"],
    leaders: [{ personOrganizerId: "leader-organizer", isPrimary: false }],
    candidates: [],
    reasons: ["test"],
    algorithmVersion: "test-v1",
  }) };
  const lockRunner = {
    connect: vi.fn().mockResolvedValue(undefined),
    query: vi.fn().mockResolvedValue([{ locked: options.lockHeld ?? true }]),
    release: vi.fn().mockResolvedValue(undefined),
  };
  const dataSource = { query: vi.fn().mockResolvedValue([]), createQueryRunner: vi.fn().mockReturnValue(lockRunner) };
  const service = new TripImportsService(
    sourcesRepository as unknown as Repository<ImportSourceEntity>,
    postsRepository as unknown as Repository<ImportedPostEntity>,
    tripsService as unknown as TripsService,
    gateway as unknown as TripImportGateway,
    notificationsService as unknown as NotificationsService,
    importedOrganizers as unknown as ImportedOrganizerResolverService,
    dataSource as unknown as DataSource,
  );
  return { service, saved, tripsService, gateway, sourcesRepository, notificationsService, importedOrganizers, lockRunner };
}

describe("TripImportsService", () => {
it("only schedules sources due by their own interval or the default", async () => {
  const { service, sourcesRepository } = setup();
  const lastRunAt = new Date(Date.now() - 31 * 60000);
  sourcesRepository.find.mockResolvedValue([
    { ...source, id: "custom", intervalMinutes: 30, lastRunAt },
    { ...source, id: "default", intervalMinutes: null, lastRunAt },
    { ...source, id: "slow", intervalMinutes: 180, lastRunAt },
    { ...source, id: "first", intervalMinutes: null, lastRunAt: null },
  ]);
  const run = vi
    .spyOn(service, "runSource")
    .mockResolvedValue({ created: 0, updated: 0, unchanged: 0, skipped: 0, cancelled: 0, errors: 0 });
  await service.runEnabledSources(120 * 60000);
  expect(run.mock.calls.map(([item]) => item.id)).toEqual(["custom", "first"]);
  expect(sourcesRepository.find).toHaveBeenCalledWith({ where: { enabled: true } });
});

  it("rechecks the schedule after locking when an admin has disabled the source", async () => {
    const { service, sourcesRepository, gateway } = setup();
    sourcesRepository.findOneOrFail.mockResolvedValueOnce({ ...source, enabled: false });
    await service.runSource({ ...source, enabled: true }, 60000);
    expect(gateway.fetchPosts).not.toHaveBeenCalled();
  });

  it("creates a trip under review from a new ride announcement", async () => {
    const { service, saved, tripsService } = setup();

    await expect(service.runSource(source)).resolves.toMatchObject({ created: 1 });

    const [fields, target] = tripsService.createImported.mock.calls[0]!;
    expect(fields).toMatchObject({
      title: "Докатиста",
      startAt: new Date("2099-10-21T16:45:00.000Z"),
      distanceKm: null,
      difficulty: null,
      asphaltPercent: null,
      externalRegistrationUrl: "https://t.me/AndreyEP",
      sourceUrl: "https://t.me/MskVelo/19663",
    });
    expect(target).toMatchObject({
      importSourceId: "source-1",
      organizerId: "leader-organizer",
      importedOrganizerId: "leader-organizer",
      leaders: [{ personOrganizerId: "leader-organizer", isPrimary: false }],
      cityId: "city-1",
    });
    expect(target.moderationComment).toContain("Не указано: дистанция, сложность, покрытие.");
    expect(tripsService.setImportedCoverImage).toHaveBeenCalledWith(
      "trip-1",
      expect.objectContaining({ mimetype: "image/jpeg" }),
    );
    expect(saved.at(-1)).toMatchObject({ status: "imported", tripId: "trip-1", kind: "single_trip" });
  });

  it.each(["own_club", "mixed", "aggregator"] as const)(
    "replays a %s announcement twice without changing its link or re-extracting it",
    async (attributionMode) => {
      const own = attributionMode === "own_club";
      const channel = { ...source, attributionMode };
      const post = createPost({
        forwardedFrom: own ? null : { name: "Клуб", url: "https://t.me/club/7" },
        text: "21 октября, 19:45. Выезжаем от МЦК Коптево",
      });
      const first = setup({ result: extraction({ trip: {
        ...trip, attribution: { ...trip.attribution, sourceUsage: "own_announcement" },
      } }) });
      first.sourcesRepository.findOneOrFail.mockResolvedValue(channel);
      first.gateway.fetchPosts.mockResolvedValue([post]);
      await expect(first.service.runSource(channel)).resolves.toMatchObject({ created: 1 });
      expect(first.importedOrganizers.resolve).toHaveBeenCalledWith(
        channel, expect.objectContaining({ sourceUsage: own ? "own_announcement" : "repost" }),
      );
      const saved = first.saved.at(-1)!;
      expect(saved).toMatchObject({ tripId: "trip-1", url: post.url, status: "imported" });
      const replay = setup({ existing: { ...saved, id: "post-1" } });
      replay.sourcesRepository.findOneOrFail.mockResolvedValue(channel);
      replay.gateway.fetchPosts.mockResolvedValue([post]);
      await expect(replay.service.runSource(channel)).resolves.toMatchObject({ unchanged: 1 });
      expect(replay.gateway.extract).not.toHaveBeenCalled();
      expect(replay.tripsService.createImported).not.toHaveBeenCalled();
    },
  );

  it("keeps the existing trip when the post text disappears", async () => {
    const run = setup({ existing: { id: "post-1", tripId: "trip-1", textHash: "old" } });
    run.gateway.fetchPosts.mockResolvedValue([createPost({ text: "  " })]);
    await run.service.runSource(source);
    expect(run.saved.at(-1)).toMatchObject({ tripId: "trip-1", sourceRevision: { kind: "unrecognized" } });
    expect(run.tripsService.cancelImported).not.toHaveBeenCalled();
    expect(run.gateway.extract).not.toHaveBeenCalled();
  });

  it("tells the moderators what a run brought", async () => {
    const { service, notificationsService } = setup();

    await service.runSource(source);

    expect(notificationsService.enqueueImportSummary).toHaveBeenCalledWith(
      "MskVelo",
      expect.objectContaining({ created: 1, updated: 0, cancelled: 0 }),
    );
  });

  it("skips posts that are not single rides or already took place", async () => {
    const digest = setup({ result: extraction({ kind: "digest", trip: null }) });
    await expect(digest.service.runSource(source)).resolves.toMatchObject({ skipped: 1 });
    expect(digest.saved.at(-1)).toMatchObject({ status: "skipped", skipReason: "Список поездок" });

    const past = setup({ result: extraction({ trip: { ...trip, startDate: "2020-10-21" } }) });
    await past.service.runSource(source);
    expect(past.saved.at(-1)).toMatchObject({ status: "skipped", skipReason: "Поездка уже прошла" });
    expect(past.importedOrganizers.resolve).not.toHaveBeenCalled();
    expect(past.tripsService.createImported).not.toHaveBeenCalled();
  });

  it("does not call the model for posts it has already seen", async () => {
    const textHash = createHash("sha256").update(createPost().text).digest("hex");
    const repeat = setup({ existing: { id: "post-1", status: "imported", textHash } });

    await expect(repeat.service.runSource(source)).resolves.toMatchObject({ unchanged: 1 });
    expect(repeat.gateway.extract).not.toHaveBeenCalled();
  });

  it("cancels the trip when its post is edited into a cancellation", async () => {
    const { service, tripsService } = setup({
      existing: { id: "post-1", status: "imported", textHash: "old", tripId: "trip-1" },
      result: extraction({ kind: "cancellation" }),
    });

    await expect(service.runSource(source)).resolves.toMatchObject({ cancelled: 1 });
    expect(tripsService.cancelImported).toHaveBeenCalledWith("trip-1");
    expect(tripsService.createImported).not.toHaveBeenCalled();
  });

  it("passes other edits of an imported post to the trip for review", async () => {
    const { service, tripsService } = setup({
      existing: { id: "post-1", status: "imported", textHash: "old", tripId: "trip-1" },
      result: extraction({ trip: { ...trip, startTime: "20:00" } }),
    });

    await expect(service.runSource(source)).resolves.toMatchObject({ updated: 1 });
    const [tripId, fields, note] = tripsService.updateImported.mock.calls[0]!;
    expect(tripId).toBe("trip-1");
    expect(fields.startAt).toEqual(new Date("2099-10-21T17:00:00.000Z"));
    expect(note).toMatch(/^Пост в канале изменён\./);
  });

  it("records model failures so the post is retried on the next run", async () => {
    const { service, saved, gateway, sourcesRepository } = setup();
    gateway.extract.mockRejectedValueOnce(new Error("API 529: overloaded"));

    await expect(service.runSource(source)).resolves.toMatchObject({ errors: 1 });
    expect(saved.at(-1)).toMatchObject({
      status: "error",
      skipReason: "API 529: overloaded",
      textHash: "",
    });
    expect(sourcesRepository.update).toHaveBeenCalledWith({ id: source.id },
      expect.objectContaining({ lastError: null, lastRunAt: expect.any(Date) }),
    );
  });

  it("skips the run while another import holds the source lock", async () => {
    const { service, gateway } = setup({ lockHeld: false });

    await expect(service.runSource(source)).resolves.toEqual({
      created: 0,
      updated: 0,
      cancelled: 0,
      skipped: 0,
      unchanged: 0,
      errors: 0,
      alreadyRunning: true,
    });
    expect(gateway.fetchPosts).not.toHaveBeenCalled();
  });

  it("adopts the existing trip instead of creating a duplicate for one post", async () => {
    const { service, saved, tripsService } = setup();
    tripsService.findImportedBySourceUrl.mockResolvedValueOnce({ id: "trip-1" });

    await expect(service.runSource(source)).resolves.toMatchObject({ created: 0, unchanged: 1 });
    expect(tripsService.createImported).not.toHaveBeenCalled();
    expect(saved.at(-1)).toMatchObject({ status: "imported", tripId: "trip-1" });
  });

  it("adopts the winner trip when a concurrent run beats the insert", async () => {
    const { service, saved, tripsService } = setup();
    tripsService.createImported.mockRejectedValueOnce(
      Object.assign(new Error("duplicate key"), { code: "23505" }),
    );
    tripsService.findImportedBySourceUrl
      .mockResolvedValueOnce(null) // pre-check before the create attempt
      .mockResolvedValueOnce({ id: "trip-1" }); // lookup after the unique violation

    await expect(service.runSource(source)).resolves.toMatchObject({ created: 0, unchanged: 1 });
    expect(saved.at(-1)).toMatchObject({ status: "imported", tripId: "trip-1" });
  });
});


describe("TripImportsService attribution edge cases", () => {
  it("releases the import lock if run metadata cannot be saved", async () => {
    const { service, sourcesRepository, lockRunner } = setup();
    sourcesRepository.update.mockRejectedValueOnce(new Error("storage failure"));
    await expect(service.runSource(source)).rejects.toThrow("storage failure");
    expect(lockRunner.query).toHaveBeenLastCalledWith(expect.stringContaining("pg_advisory_unlock"), expect.any(Array));
    expect(lockRunner.release).toHaveBeenCalledOnce();
  });

  it("keeps the previous field comparison and its baseline while a newer edit is retried", async () => {
    const sourceRevision = { kind: "trip", title: "Pending" };
    const sourceSnapshot = { kind: "trip", title: "Original" };
    const run = setup({ existing: { id: "p", tripId: "t", textHash: "old", sourceRevision, sourceSnapshot }, result: null });
    await run.service.runSource(source);
    expect(run.saved.at(-1)).toMatchObject({ status: "error", textHash: "old", sourceRevision, sourceSnapshot });
  });

  it("discards a stale cancellation when a newer edit fails extraction", async () => {
    const { service, saved } = setup({
      existing: { id: "p", tripId: "t", textHash: "old", sourceRevision: { kind: "cancellation" } },
      result: null,
    });
    await expect(service.runSource(source)).resolves.toMatchObject({ errors: 1 });
    expect(saved.at(-1)).toMatchObject({ sourceRevision: null, sourceRevisionReceivedAt: null, status: "error" });
  });

  it("compares managed edits without creating new organizer profiles", async () => {
    const { service, saved, tripsService, importedOrganizers } = setup({
      existing: { id: "p", tripId: "t", textHash: "old" },
    });
    tripsService.getBySlugOrId.mockResolvedValueOnce({ managementMode: "organizer", sourceSyncMode: "compare" });
    await service.runSource(source);
    expect(importedOrganizers.resolve).not.toHaveBeenCalled();
    expect(tripsService.updateImported).not.toHaveBeenCalled();
    expect(saved.at(-1)?.sourceRevision).toMatchObject({ kind: "trip" });
  });

  it("IMP-020 stores a source revision instead of overwriting after takeover", async () => {
    const { service, saved, tripsService } = setup({
      existing: { id: "post-1", status: "imported", textHash: "old", tripId: "trip-1" },
      result: extraction({ trip: { ...trip, startTime: "20:00" } }),
    });
    tripsService.updateImported.mockResolvedValueOnce("locked");
    await expect(service.runSource(source)).resolves.toMatchObject({ unchanged: 1 });
    expect(saved.at(-1)?.sourceRevision).toMatchObject({
      kind: "trip", title: "Докатиста", startAt: "2099-10-21T17:00:00.000Z",
    });
  });

  it("IMP-021 stores a cancellation for review after takeover", async () => {
    const { service, saved, tripsService } = setup({
      existing: { id: "post-1", status: "imported", textHash: "old", tripId: "trip-1" },
      result: extraction({ kind: "cancellation" }),
    });
    tripsService.cancelImported.mockResolvedValueOnce(false);
    await expect(service.runSource(source)).resolves.toMatchObject({ unchanged: 1 });
    expect(saved.at(-1)?.sourceRevision).toMatchObject({ kind: "cancellation" });
  });

  it("IMP-022 keeps an unconfirmed attribution but still gives the trip an organizer and a source", async () => {
    const { service, tripsService, importedOrganizers } = setup();
    importedOrganizers.resolve.mockResolvedValueOnce({
      status: "unknown", organizerId: "channel-candidate", leaderPersonOrganizerIds: [], leaders: [],
      candidates: [], reasons: ["no_explicit_organizer_channel_fallback"], algorithmVersion: "test-v1",
    });
    await service.runSource(source);
    expect(tripsService.createImported.mock.calls[0]?.[1]).toMatchObject({
      importSourceId: "source-1", organizerId: "channel-candidate", importedOrganizerId: "channel-candidate",
    });
  });

  it("IMP-024 records a retryable resolver error without creating a trip", async () => {
    const { service, saved, tripsService, importedOrganizers } = setup();
    importedOrganizers.resolve.mockRejectedValueOnce(new Error("resolver unavailable"));
    await expect(service.runSource(source)).resolves.toMatchObject({ errors: 1 });
    expect(saved.at(-1)).toMatchObject({ status: "error", skipReason: expect.stringContaining("resolver unavailable") });
    expect(tripsService.createImported).not.toHaveBeenCalled();
  });
});
