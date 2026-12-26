import { slugifyTripTitle } from "@biketrips/domain";
import { EventSubscriber, type EntityManager, type EntitySubscriberInterface, type InsertEvent, type UpdateEvent } from "typeorm";

import { OrganizerEntity } from "./entities/organizer.entity.js";

export const organizerUuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

// Reserve old names too, so a shared link can never be taken over by a different club.
export async function assignClubSlug(manager: EntityManager, id: string, name: string): Promise<string> {
  const title = slugifyTripTitle(name) || "club";
  const base = title === "me" || organizerUuid.test(title) ? `club-${title}` : title;
  for (let suffix = 1; ; suffix++) {
    const slug = suffix === 1 ? base : `${base}-${suffix}`;
    const rows = await manager.query(
      `INSERT INTO club_slugs (slug, organizer_id) VALUES ($1, $2)
       ON CONFLICT (slug) DO UPDATE SET organizer_id = EXCLUDED.organizer_id
       WHERE club_slugs.organizer_id = EXCLUDED.organizer_id RETURNING slug`,
      [slug, id],
    );
    if (rows.length) {
      await manager.query("UPDATE organizers SET public_slug = $1 WHERE id = $2", [slug, id]);
      return slug;
    }
  }
}

// All club creation paths (including both importers) save through TypeORM.
@EventSubscriber()
export class ClubSlugSubscriber implements EntitySubscriberInterface<OrganizerEntity> {
  listenTo() {
    return OrganizerEntity;
  }

  async afterInsert({ manager, entity }: InsertEvent<OrganizerEntity>) {
    if (entity.kind === "club") {
      entity.publicSlug = await assignClubSlug(manager, entity.id, entity.displayName);
    }
  }

  async afterUpdate({ manager, entity, updatedColumns }: UpdateEvent<OrganizerEntity>) {
    if (entity?.kind === "club" && updatedColumns.some((column) => column.propertyName === "displayName")) {
      entity.publicSlug = await assignClubSlug(manager, entity.id, entity.displayName);
    }
  }
}
