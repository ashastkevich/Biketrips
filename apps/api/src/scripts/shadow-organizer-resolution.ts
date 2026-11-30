import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const workspaceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

import { appDataSource } from "../infrastructure/database/data-source.js";
import { ImportedPostEntity } from "../infrastructure/database/entities/imported-post.entity.js";
import { ImportedOrganizerResolverService } from "../modules/organizers/imported-organizer-resolver.service.js";
import { OrganizerAliasEntity } from "../infrastructure/database/entities/organizer-alias.entity.js";
import { OrganizerExternalIdentityEntity } from "../infrastructure/database/entities/organizer-external-identity.entity.js";
import { OrganizerEntity } from "../infrastructure/database/entities/organizer.entity.js";
import { TelegramAccountEntity } from "../infrastructure/database/entities/telegram-account.entity.js";
import { UserEntity } from "../infrastructure/database/entities/user.entity.js";
import { adaptPostExtraction } from "../modules/trip-imports/trip-post-extraction.js";

const rollback = new Error("SHADOW_COMPARISON_ROLLBACK");
let report: Record<string, unknown> = {};
await appDataSource.initialize();
try {
  await appDataSource.transaction(async (manager) => {
    const posts = await manager.getRepository(ImportedPostEntity).find({
      relations: { source: true, trip: true },
      order: { postedAt: "ASC" },
    });
    const results: Record<string, unknown>[] = [];
    for (const post of posts) {
      if (!post.extraction || !post.trip) continue;
      const trip = post.trip;
      try {
        await manager.transaction(async (nested) => {
          const resolver = new ImportedOrganizerResolverService(
            nested.getRepository(OrganizerEntity),
            nested.getRepository(UserEntity),
            nested.getRepository(OrganizerAliasEntity),
            nested.getRepository(OrganizerExternalIdentityEntity),
            nested.getRepository(TelegramAccountEntity),
          );
          const extraction = adaptPostExtraction(post.extraction);
          if (!extraction.trip) return;
          const resolution = await resolver.resolve(post.source, extraction.trip.attribution);
          results.push({
            postId: post.id,
            tripId: trip.id,
            url: post.url,
            legacyOrganizerId: trip.organizerId,
            legacyAttributionStatus: post.attributionStatus,
            shadowOrganizerId: resolution.organizerId,
            shadowAttributionStatus: resolution.status,
            changed: trip.organizerId !== resolution.organizerId ||
              post.attributionStatus !== resolution.status,
            candidates: resolution.candidates,
            reasons: resolution.reasons,
          });
        });
      } catch (error) {
        results.push({
          postId: post.id,
          tripId: post.trip.id,
          url: post.url,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    report = {
      generatedAt: new Date().toISOString(),
      mode: "shadow_rollback",
      compared: results.length,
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
console.log(JSON.stringify({ ...report, results: undefined, report: file }, null, 2));
