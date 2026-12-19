import type { EntityManager } from "typeorm";
import { ImportedPostEntity } from "../../infrastructure/database/entities/imported-post.entity.js";
import { TripLeaderEntity } from "../../infrastructure/database/entities/trip-leader.entity.js";

/** Keep the accepted attribution in sync without rewriting the original extracted evidence. */
export async function refreshImportedLeaders(manager: EntityManager, tripId: string) {
  const leaders = (await manager.find(TripLeaderEntity, {
    where: { tripId, status: "active", isPublic: true },
    order: { isPrimary: "DESC", createdAt: "ASC", id: "ASC" },
  })).map(({ personOrganizerId, isPrimary }) => ({ personOrganizerId, isPrimary }));
  const snapshot = { leaders, leaderPersonOrganizerIds: leaders.map(row => row.personOrganizerId) };
  await manager.createQueryBuilder().update(ImportedPostEntity)
    .set({ organizerResolution: () => "organizer_resolution || CAST(:snapshot AS jsonb)" })
    .where("trip_id = :tripId AND organizer_resolution IS NOT NULL", { tripId, snapshot: JSON.stringify(snapshot) })
    .execute();
}
