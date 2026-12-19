import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const workspaceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

import { appDataSource } from "../infrastructure/database/data-source.js";
import { TripEntity } from "../infrastructure/database/entities/trip.entity.js";
import { ImportedPostEntity } from "../infrastructure/database/entities/imported-post.entity.js";
import { ImportSourceEntity } from "../infrastructure/database/entities/import-source.entity.js";
import { ImportedOrganizerResolverService } from "../modules/organizers/imported-organizer-resolver.service.js";
import { OrganizerAliasEntity } from "../infrastructure/database/entities/organizer-alias.entity.js";
import { OrganizerExternalIdentityEntity } from "../infrastructure/database/entities/organizer-external-identity.entity.js";
import { OrganizerEntity } from "../infrastructure/database/entities/organizer.entity.js";
import { TelegramAccountEntity } from "../infrastructure/database/entities/telegram-account.entity.js";
import { UserEntity } from "../infrastructure/database/entities/user.entity.js";
import { adaptPostExtraction } from "../modules/trip-imports/trip-post-extraction.js";

const rollback = new Error("SHADOW_COMPARISON_ROLLBACK");
let report: Record<string, unknown> = {};
const rows: string[] = [];
const cell = (value: string) => value.replace(/[|\r\n]/g, " ").replace(/[<>[\]*_`]/g, char => "\\" + char);

await appDataSource.initialize();
try {
  await appDataSource.transaction("REPEATABLE READ", async (manager) => {
    const posts = await manager.getRepository(ImportedPostEntity).find({
      relations: { source: true, trip: { leaders: true } },
      order: { postedAt: "ASC" },
    });
    const results: Record<string, unknown>[] = [];
    const imported = await manager.find(TripEntity, { where: { source: "telegram_import" }, select: { id: true } });
    const linked = new Set(posts.flatMap(post => post.tripId ? [post.tripId] : []));
    const missingPostIds = imported.filter(trip => !linked.has(trip.id)).map(trip => trip.id);
    const original = new Set((await manager.find(OrganizerEntity, { select: { id: true } })).map(row => row.id));
    for (const post of posts) {
      if (!post.trip) continue;
      const trip = post.trip;
      const leaders = trip.leaders.filter(row => row.status === "active")
        .map(({ personOrganizerId, isPrimary, canManage, isPublic, source }) =>
          ({ personOrganizerId, isPrimary, canManage, isPublic, source }));
      const unexpectedManagement = leaders.some(row => row.source === "telegram_import" && row.canManage);
      const current = {
        unexpectedManagement, title: trip.title,
        postId: post.id, sourceId: post.sourceId, tripId: trip.id, url: post.url,
        legacyOrganizerId: trip.organizerId, legacyAttributionStatus: post.attributionStatus,
        managementMode: trip.managementMode, sourceSyncMode: trip.sourceSyncMode, status: trip.status,
        pendingSourceRevision: Boolean(post.sourceRevision), leaders,
      };
      try {
        await manager.transaction(async (nested) => {
          const resolver = new ImportedOrganizerResolverService(
            nested.getRepository(OrganizerEntity),
            nested.getRepository(UserEntity),
            nested.getRepository(OrganizerAliasEntity),
            nested.getRepository(OrganizerExternalIdentityEntity),
            nested.getRepository(TelegramAccountEntity),
            nested.getRepository(ImportSourceEntity),
          );
          const extraction = adaptPostExtraction(post.extraction);
          if (!extraction.trip) {
            results.push({ ...current, skipped: extraction.kind, needsReview: true });
            return;
          }
          const resolution = await resolver.resolve(post.source, extraction.trip.attribution);
          const stored = leaders.map(row => row.personOrganizerId);
          const proposed = resolution.leaderPersonOrganizerIds;
          const added = proposed.filter(id => !stored.includes(id));
          const removed = stored.filter(id => !proposed.includes(id));
          const currentPrimary = leaders.find(row => row.isPrimary)?.personOrganizerId ?? null;
          const proposedPrimary = resolution.leaders.find(row => row.isPrimary)?.personOrganizerId ?? null;
          const registrationChanged = trip.externalRegistrationUrl !== (extraction.trip.registrationUrl ?? post.url);
          const sourceChanged = trip.sourceUrl !== post.url;
          const changed = trip.organizerId !== resolution.organizerId || post.attributionStatus !== resolution.status ||
            !!added.length || !!removed.length || currentPrimary !== proposedPrimary || registrationChanged || sourceChanged;
          results.push({
            ...current, leaderChanged: !!added.length || !!removed.length || currentPrimary !== proposedPrimary,
            added, removed, currentPrimary, proposedPrimary, registrationChanged, sourceChanged,
            changed,
            needsReview: changed || unexpectedManagement || resolution.status !== "resolved" || !!post.sourceRevision,
            shadowLeaders: resolution.leaders,
            shadowOrganizerId: resolution.organizerId,
            shadowAttributionStatus: resolution.status,
            candidates: resolution.candidates,
            reasons: resolution.reasons,
          });
        });
      } catch (error) {
        results.push({
          ...current, needsReview: true,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    const profiles = await manager.find(OrganizerEntity, { select: { id: true, displayName: true } });
    const names = new Map(profiles.map(profile => [profile.id, profile.displayName]));
    const name = (id: unknown) => typeof id === "string"
      ? cell(names.get(id) ?? id) + (original.has(id) ? "" : " (новый)") : "—";
    const team = (leaders: unknown) => (leaders as { personOrganizerId: string; isPrimary: boolean }[] | undefined)
      ?.map(row => name(row.personOrganizerId) + (row.isPrimary ? " (осн.)" : "")).join(", ") || "—";
    for (const row of results) {
      const issues = [
        row.error && "ошибка разбора", row.skipped && "нет анонса", row.pendingSourceRevision && "новая версия",
        row.unexpectedManagement && "проверить права", row.registrationChanged && "запись", row.sourceChanged && "источник",
        row.shadowOrganizerId !== undefined && row.legacyOrganizerId !== row.shadowOrganizerId && "организатор",
        row.leaderChanged && "ведущие", row.shadowAttributionStatus && row.legacyAttributionStatus !== row.shadowAttributionStatus && "статус",
        row.shadowAttributionStatus === "needs_review" && "неоднозначно",
      ].filter(Boolean);
      const link = /^https:\/\/t\.me\/[a-zA-Z0-9_]+\/\d+$/.test(String(row.url)) ? " [Пост](" + row.url + ")" : "";
      rows.push("| " + [cell(String(row.title)) + link, name(row.legacyOrganizerId), name(row.shadowOrganizerId),
        team(row.leaders), team(row.shadowLeaders), issues.join(", ") || (row.needsReview ? "проверить" : "совпадает")].join(" | ") + " |");
    }
    report = {
      generatedAt: new Date().toISOString(),
      mode: "shadow_rollback",
      importedTrips: imported.length,
      unlinkedTripIds: missingPostIds,
      linkedPosts: results.length,
      skipped: results.filter(row => "skipped" in row).length,
      compared: results.filter(row => "changed" in row).length,
      needsReview: results.filter(row => row.needsReview).length,
      leaderDifferences: results.filter(row => row.leaderChanged).length,
      organizerDifferences: results.filter(row => "shadowOrganizerId" in row && row.legacyOrganizerId !== row.shadowOrganizerId).length,
      unexpectedManagement: results.filter(row => row.unexpectedManagement).length,
      changed: results.filter((result) => result.changed === true).length,
      errors: results.filter((result) => "error" in result).length,
      results,
    };
    throw rollback;
  });
} catch (error) {
  if (error !== rollback) throw error;
} finally {
  await appDataSource.destroy();
}

const directory = path.join(workspaceRoot, "storage", "import-reports");
await mkdir(directory, { recursive: true });
const file = path.join(directory, `shadow-organizer-resolution-${new Date().toISOString().replaceAll(":", "-")}.json`);
await writeFile(file, `${JSON.stringify(report, null, 2)}\n`);
const summary = file.replace(/\.json$/, ".md");
await writeFile(summary, [
  "# Сверка импортированных поездок", "",
  "Проверено постов с поездками — " + report.linkedPosts + ". Требуют разбора — " + report.needsReview + ".",
  "Поездки без поста — " + ((report.unlinkedTripIds as string[]).join(", ") || "нет") + ".", "",
  "Предложения не применены. Пометка «новый» означает временный профиль, «осн.» обозначает основного ведущего. Совпадение имени не подтверждает личность.", "",
  "| Поездка | Организатор сейчас | Предложен | Ведущие сейчас | Предложены | Проверить |",
  "| --- | --- | --- | --- | --- | --- |", ...rows, "",
].join("\n"));
console.log(JSON.stringify({ ...report, results: undefined, report: file, summary }, null, 2));
