import { slugifyTripTitle } from "@biketrips/domain";
import { EventSubscriber, type EntityManager, type EntitySubscriberInterface, type InsertEvent, type UpdateEvent } from "typeorm";

import { OrganizerEntity } from "./entities/organizer.entity.js";
import { UserEntity } from "./entities/user.entity.js";

export const organizerUuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

// Reserve old names too, so a shared link can never be taken over by a different organizer.
export async function assignOrganizerSlug(
  manager: EntityManager,
  id: string,
  name: string,
  kind: "person" | "club",
  table: "club_slugs" | "organizer_slugs" = "organizer_slugs",
): Promise<string> {
  const prefix = kind === "club" ? "club" : "organizer";
  const title = slugifyTripTitle(name) || prefix;
  const base = title === "me" || organizerUuid.test(title) ? `${prefix}-${title}` : title;
  for (let suffix = 1; ; suffix++) {
    const slug = suffix === 1 ? base : `${base}-${suffix}`;
    const rows = await manager.query(
      `INSERT INTO ${table} (slug, organizer_id) VALUES ($1, $2)
       ON CONFLICT (slug) DO UPDATE SET organizer_id = EXCLUDED.organizer_id
       WHERE ${table}.organizer_id = EXCLUDED.organizer_id RETURNING slug`,
      [slug, id],
    );
    if (rows.length) {
      await manager.query("UPDATE organizers SET public_slug = $1 WHERE id = $2", [slug, id]);
      return slug;
    }
  }
}

// A personal profile displays the linked user's name, including after a claim.
async function refreshSlug(manager: EntityManager, organizer: OrganizerEntity) {
  if (organizer.kind === "channel") return;
  const name = organizer.kind === "person"
    ? (await manager.findOneByOrFail(UserEntity, { id: organizer.userId })).name
    : organizer.displayName;
  organizer.publicSlug = await assignOrganizerSlug(manager, organizer.id, name, organizer.kind);
}

@EventSubscriber()
export class OrganizerSlugSubscriber implements EntitySubscriberInterface<OrganizerEntity> {
  listenTo() {
    return OrganizerEntity;
  }

  async afterInsert({ manager, entity }: InsertEvent<OrganizerEntity>) {
    await refreshSlug(manager, entity);
  }

  async afterUpdate({ manager, entity, updatedColumns, updatedRelations }: UpdateEvent<OrganizerEntity>) {
    if (!entity?.id) return;
    const renamed = entity.kind === "club" && updatedColumns.some((column) => column.propertyName === "displayName");
    const relinked = entity.kind === "person" && (
      updatedColumns.some((column) => column.databaseName === "user_id") ||
      updatedRelations.some((relation) => relation.propertyName === "user")
    );
    if (renamed || relinked) await refreshSlug(manager, entity as OrganizerEntity);
  }
}

@EventSubscriber()
export class UserNameSubscriber implements EntitySubscriberInterface<UserEntity> {
  listenTo() {
    return UserEntity;
  }

  async afterUpdate({ manager, entity, updatedColumns }: UpdateEvent<UserEntity>) {
    if (!entity?.id || !updatedColumns.some((column) => column.propertyName === "name")) return;
    const profiles = await manager.find(OrganizerEntity, {
      select: { id: true },
      where: { userId: entity.id, kind: "person" },
    });
    for (const profile of profiles) {
      await assignOrganizerSlug(manager, profile.id, entity.name, "person");
    }
  }
}
