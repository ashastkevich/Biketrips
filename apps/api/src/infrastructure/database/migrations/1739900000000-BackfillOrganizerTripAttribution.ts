import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Switches existing trips to the expanded attribution model without deleting legacy fields.
 * Only explicit, existing person identities become historical leaders. Channels, missing
 * sources and null attributions remain reviewable instead of being guessed or merged.
 *
 * Every statement is guarded by "not switched yet" (`management_mode IS NULL`) or by
 * "no row exists at all", so a repeated run is a no-op instead of a second switch.
 * Without those guards the operators would converge back to the legacy state and undo
 * takeovers, manual attributions and revoked leaderships made after the first run.
 */
export class BackfillOrganizerTripAttribution1739900000000 implements MigrationInterface {
  name = "BackfillOrganizerTripAttribution1739900000000";

  async up(queryRunner: QueryRunner): Promise<void> {
    // Unknown imported organizers are real data, not a reason to substitute the source channel.
    await queryRunner.query(`ALTER TABLE trips ALTER COLUMN organizer_id DROP NOT NULL`);

    await queryRunner.query(`
      UPDATE trips trip
      SET
        created_by_user_id = organizer.user_id,
        import_source_id = NULL,
        management_mode = 'organizer',
        source_sync_mode = NULL
      FROM organizers organizer
      WHERE trip.source = 'native'
        AND trip.management_mode IS NULL
        AND organizer.id = trip.organizer_id
        AND (
          trip.created_by_user_id IS DISTINCT FROM organizer.user_id
          OR trip.import_source_id IS NOT NULL
          OR trip.source_sync_mode IS NOT NULL
        )
    `);

    await queryRunner.query(`
      WITH trip_source AS (
        SELECT post.trip_id, min(post.source_id::text)::uuid AS source_id
        FROM imported_posts post
        WHERE post.trip_id IS NOT NULL
        GROUP BY post.trip_id
        HAVING count(DISTINCT post.source_id) = 1
      ), legacy_trip AS (
        SELECT source.trip_id, source.source_id, trip.imported_organizer_id, trip.organizer_id
        FROM trip_source source
        INNER JOIN trips trip ON trip.id = source.trip_id
        WHERE trip.source <> 'native'
      )
      UPDATE trips trip
      SET
        import_source_id = legacy.source_id,
        created_by_user_id = NULL,
        management_mode = 'platform',
        source_sync_mode = 'automatic',
        organizer_id = CASE
          WHEN imported.kind IN ('person', 'club') THEN imported.id
          WHEN legacy.imported_organizer_id IS NULL THEN NULL
          ELSE legacy.organizer_id
        END
      FROM legacy_trip legacy
      LEFT JOIN organizers imported ON imported.id = legacy.imported_organizer_id
      WHERE trip.id = legacy.trip_id
        AND trip.management_mode IS NULL
        AND (
          trip.import_source_id IS DISTINCT FROM legacy.source_id
          OR trip.created_by_user_id IS NOT NULL
          OR trip.source_sync_mode IS DISTINCT FROM 'automatic'
          OR trip.organizer_id IS DISTINCT FROM CASE
            WHEN imported.kind IN ('person', 'club') THEN imported.id
            WHEN legacy.imported_organizer_id IS NULL THEN NULL
            ELSE legacy.organizer_id
          END
        )
    `);

    await queryRunner.query(`
      UPDATE trips trip
      SET
        created_by_user_id = NULL,
        management_mode = 'platform',
        source_sync_mode = 'automatic',
        organizer_id = CASE
          WHEN imported.kind IN ('person', 'club') THEN imported.id
          WHEN trip.imported_organizer_id IS NULL THEN NULL
          ELSE trip.organizer_id
        END
      FROM organizers imported
      WHERE trip.source <> 'native'
        AND trip.management_mode IS NULL
        AND imported.id = trip.imported_organizer_id
        AND imported.kind IN ('person', 'club')
        AND (
          trip.created_by_user_id IS NOT NULL
          OR trip.source_sync_mode IS DISTINCT FROM 'automatic'
          OR trip.organizer_id IS DISTINCT FROM imported.id
        )
    `);

    await queryRunner.query(`
      INSERT INTO trip_leaders (
        trip_id, person_organizer_id, status, is_primary, is_public,
        can_manage, source, accepted_at
      )
      SELECT trip.id, imported.id, 'active',
        NOT EXISTS (
          SELECT 1 FROM trip_leaders existing
          WHERE existing.trip_id = trip.id AND existing.status = 'active' AND existing.is_primary = true
        ),
        true, false, 'telegram_import', trip.created_at
      FROM trips trip
      INNER JOIN organizers imported ON imported.id = trip.imported_organizer_id
      WHERE trip.source <> 'native'
        AND imported.kind = 'person'
        AND trip.management_mode = 'platform'
        AND NOT EXISTS (
          SELECT 1 FROM imported_posts processed
          WHERE processed.trip_id = trip.id AND processed.organizer_resolution IS NOT NULL
        )
        AND NOT EXISTS (
          SELECT 1 FROM trip_leaders existing
          WHERE existing.trip_id = trip.id AND existing.person_organizer_id = imported.id
        )
      ON CONFLICT DO NOTHING
    `);

    // Old club extractions may name real leaders. Never create profiles or fuzzy matches here.
    await queryRunner.query(`
      WITH extracted_usernames AS (
        SELECT
          post.trip_id,
          ordinality,
          lower(trim(both '@' from username.value)) AS username
        FROM imported_posts post
        INNER JOIN trips trip ON trip.id = post.trip_id
        INNER JOIN organizers imported ON imported.id = trip.imported_organizer_id AND imported.kind IN ('club', 'person')
        CROSS JOIN LATERAL jsonb_array_elements_text(COALESCE(post.extraction #> '{trip,leaderUsernames}', post.extraction -> 'leaderUsernames')) WITH ORDINALITY AS username(value, ordinality)
        WHERE post.trip_id IS NOT NULL
          AND post.organizer_resolution IS NULL
          AND trip.management_mode = 'platform'
          AND jsonb_typeof(COALESCE(post.extraction #> '{trip,leaderUsernames}', post.extraction -> 'leaderUsernames')) = 'array'
      ), ambiguous_usernames AS (
        -- Telegram handles are unique, but our column is case-sensitive. Two profiles
        -- sharing a lowercased handle make the match a coin flip: send it to review.
        SELECT extracted.trip_id, extracted.username
        FROM extracted_usernames extracted
        INNER JOIN organizers person ON lower(person.telegram_username) = extracted.username AND person.kind = 'person'
        GROUP BY extracted.trip_id, extracted.username
        HAVING count(DISTINCT person.id) > 1
      ), unique_people AS (
        SELECT extracted.trip_id, min(extracted.ordinality) AS ordinality, person.id AS person_id
        FROM extracted_usernames extracted
        INNER JOIN organizers person ON lower(person.telegram_username) = extracted.username AND person.kind = 'person'
        WHERE NOT EXISTS (
          SELECT 1 FROM ambiguous_usernames ambiguous
          WHERE ambiguous.trip_id = extracted.trip_id AND ambiguous.username = extracted.username
        )
        GROUP BY extracted.trip_id, person.id
      )
      INSERT INTO trip_leaders (
        trip_id, person_organizer_id, status, is_primary, is_public,
        can_manage, source, accepted_at
      )
      SELECT
        people.trip_id, people.person_id, 'active',
        NOT EXISTS (
          SELECT 1 FROM trip_leaders existing
          WHERE existing.trip_id = people.trip_id AND existing.status = 'active' AND existing.is_primary = true
        ) AND people.ordinality = (
          SELECT min(first.ordinality) FROM unique_people first WHERE first.trip_id = people.trip_id
        ),
        true, false, 'telegram_import', trip.created_at
      FROM unique_people people
      INNER JOIN trips trip ON trip.id = people.trip_id
      WHERE NOT EXISTS (
        SELECT 1 FROM trip_leaders existing
        WHERE existing.trip_id = people.trip_id AND existing.person_organizer_id = people.person_id
      )
      ON CONFLICT DO NOTHING
    `);

    await queryRunner.query(`
      UPDATE imported_posts post
      SET attribution_status = CASE
        WHEN trip.id IS NULL THEN post.attribution_status
        WHEN trip.import_source_id IS NULL THEN 'needs_review'
        WHEN imported.id IS NULL THEN 'unknown'
        WHEN imported.kind IN ('person', 'club') THEN 'resolved'
        ELSE 'needs_review'
      END
      FROM trips trip
      LEFT JOIN organizers imported ON imported.id = trip.imported_organizer_id
      WHERE post.trip_id = trip.id
        AND post.attribution_reviewed_at IS NULL
        AND post.organizer_resolution IS NULL
        AND post.attribution_status IS DISTINCT FROM CASE
          WHEN trip.import_source_id IS NULL THEN 'needs_review'
          WHEN imported.id IS NULL THEN 'unknown'
          WHEN imported.kind IN ('person', 'club') THEN 'resolved'
          ELSE 'needs_review'
        END
    `);

    // A leader username that matches several profiles is an ambiguity, not an attribution.
    await queryRunner.query(`
      UPDATE imported_posts post
      SET attribution_status = 'needs_review'
      WHERE post.attribution_reviewed_at IS NULL
        AND post.organizer_resolution IS NULL
        AND post.attribution_status IS DISTINCT FROM 'needs_review'
        AND jsonb_typeof(COALESCE(post.extraction #> '{trip,leaderUsernames}', post.extraction -> 'leaderUsernames')) = 'array'
        AND EXISTS (
          SELECT 1
          FROM jsonb_array_elements_text(COALESCE(post.extraction #> '{trip,leaderUsernames}', post.extraction -> 'leaderUsernames')) AS username(value)
          INNER JOIN organizers person
            ON lower(person.telegram_username) = lower(trim(both '@' from username.value))
            AND person.kind = 'person'
          GROUP BY lower(trim(both '@' from username.value))
          HAVING count(DISTINCT person.id) > 1
        )
    `);

    await queryRunner.query(`
      UPDATE imported_posts post
      SET organizer_resolution = jsonb_build_object(
        'status', post.attribution_status,
        'organizerId', CASE
          WHEN organizer.id IS NOT NULL AND organizer.kind IN ('person', 'club') THEN organizer.id
          ELSE NULL
        END,
        'leaderPersonOrganizerIds', COALESCE((
          SELECT jsonb_agg(leader.person_organizer_id)
          FROM trip_leaders leader
          WHERE leader.trip_id = post.trip_id AND leader.status = 'active'
        ), '[]'::jsonb),
        'candidates', '[]'::jsonb,
        'reasons', CASE
          WHEN post.attribution_status = 'resolved' THEN '["legacy_explicit_attribution"]'::jsonb
          WHEN post.attribution_status = 'unknown' THEN '["legacy_organizer_missing"]'::jsonb
          ELSE '["legacy_attribution_requires_review"]'::jsonb
        END,
        'algorithmVersion', 'legacy-backfill-v1'
      )
      FROM trips trip
      LEFT JOIN organizers organizer ON organizer.id = trip.organizer_id
      WHERE post.trip_id = trip.id
        AND post.organizer_resolution IS NULL
    `);

    await queryRunner.query(`
      INSERT INTO organizer_external_identities (
        organizer_id, provider, external_id, handle, is_verified, metadata
      )
      SELECT source.organizer_id, 'telegram_channel', source.external_id, lower(source.handle), false,
        jsonb_build_object('source', 'legacy_backfill')
      FROM import_sources source
      WHERE source.external_id IS NOT NULL
      ON CONFLICT (provider, external_id) DO NOTHING
    `);

    await queryRunner.query(`
      INSERT INTO organizer_aliases (organizer_id, kind, value_normalized, valid_from)
      SELECT organizer.id, 'telegram_username', lower(trim(both '@' from organizer.telegram_username)), organizer.created_at
      FROM organizers organizer
      WHERE organizer.telegram_username IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM organizer_aliases alias
          WHERE alias.organizer_id = organizer.id
            AND alias.kind = 'telegram_username'
            AND alias.value_normalized = lower(trim(both '@' from organizer.telegram_username))
            AND alias.valid_to IS NULL
        )
    `);
    await queryRunner.query(`
      INSERT INTO organizer_aliases (organizer_id, kind, value_normalized, source_id, valid_from)
      SELECT source.organizer_id, 'telegram_username', lower(trim(both '@' from source.handle)), source.id, source.created_at
      FROM import_sources source
      WHERE NOT EXISTS (
        SELECT 1 FROM organizer_aliases alias
        WHERE alias.organizer_id = source.organizer_id
          AND alias.kind = 'telegram_username'
          AND alias.value_normalized = lower(trim(both '@' from source.handle))
          AND alias.source_id = source.id
          AND alias.valid_to IS NULL
      )
    `);
    await queryRunner.query(`
      INSERT INTO organizer_aliases (organizer_id, kind, value_normalized, valid_from)
      SELECT organizer.id, 'display_name', lower(trim(organizer.display_name)), organizer.created_at
      FROM organizers organizer
      WHERE length(trim(organizer.display_name)) > 0
        -- The fallback column exists only on a rerun after 174030. A technical
        -- source candidate must never become a matchable club alias.
        AND NOT EXISTS (
          SELECT 1 FROM import_sources src
          WHERE to_jsonb(src)->>'fallback_organizer_id' = organizer.id::text
        )
        AND NOT EXISTS (
          SELECT 1 FROM organizer_aliases alias
          WHERE alias.organizer_id = organizer.id
            AND alias.kind = 'display_name'
            AND alias.value_normalized = lower(trim(organizer.display_name))
            AND alias.valid_to IS NULL
        )
    `);
  }

  async down(): Promise<void> {
    // Intentionally non-destructive: legacy columns remain available for a code rollback.
  }
}
