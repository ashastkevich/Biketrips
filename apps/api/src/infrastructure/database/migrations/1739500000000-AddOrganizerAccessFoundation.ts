import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Expand-only foundation for club memberships and scoped trip leadership.
 * Legacy ownership and imported-organizer columns remain in place until backfill,
 * reconciliation and an explicitly approved contract migration are complete.
 */
export class AddOrganizerAccessFoundation1739500000000 implements MigrationInterface {
  name = "AddOrganizerAccessFoundation1739500000000";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE organizers
        ADD COLUMN avatar_url text,
        ADD COLUMN city_id uuid REFERENCES cities(id) ON DELETE SET NULL,
        ADD COLUMN verified_at timestamptz,
        ADD COLUMN claimed_at timestamptz,
        ADD COLUMN archived_at timestamptz
    `);
    await queryRunner.query(
      `CREATE INDEX organizers_city_idx ON organizers (city_id) WHERE city_id IS NOT NULL`
    );

    await queryRunner.query(`
      ALTER TABLE import_sources
        ADD COLUMN external_id text,
        ADD COLUMN attribution_mode text NOT NULL DEFAULT 'mixed'
          CHECK (attribution_mode IN ('own_club', 'mixed', 'aggregator')),
        ADD COLUMN default_organizer_id uuid REFERENCES organizers(id) ON DELETE SET NULL
    `);
    await queryRunner.query(
      `CREATE INDEX import_sources_external_id_idx ON import_sources (external_id) WHERE external_id IS NOT NULL`
    );
    await queryRunner.query(
      `CREATE INDEX import_sources_default_organizer_idx ON import_sources (default_organizer_id) WHERE default_organizer_id IS NOT NULL`
    );

    await queryRunner.query(`
      ALTER TABLE trips
        ADD COLUMN created_by_user_id uuid REFERENCES users(id),
        ADD COLUMN import_source_id uuid REFERENCES import_sources(id),
        ADD COLUMN management_mode text CHECK (management_mode IN ('platform', 'organizer')),
        ADD COLUMN source_sync_mode text CHECK (source_sync_mode IN ('automatic', 'compare', 'locked'))
    `);
    await queryRunner.query(
      `CREATE INDEX trips_created_by_user_idx ON trips (created_by_user_id) WHERE created_by_user_id IS NOT NULL`
    );
    await queryRunner.query(
      `CREATE INDEX trips_import_source_idx ON trips (import_source_id) WHERE import_source_id IS NOT NULL`
    );

    await queryRunner.query(`
      ALTER TABLE imported_posts
        ADD COLUMN organizer_resolution jsonb,
        ADD COLUMN attribution_status text
          CHECK (attribution_status IN ('resolved', 'needs_review', 'unknown')),
        ADD COLUMN attribution_reviewed_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
        ADD COLUMN attribution_reviewed_at timestamptz
    `);
    await queryRunner.query(
      `CREATE INDEX imported_posts_attribution_status_idx ON imported_posts (attribution_status) WHERE attribution_status IS NOT NULL`
    );

    await queryRunner.query(`
      CREATE TABLE organizer_memberships (
        id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        organizer_id uuid NOT NULL REFERENCES organizers(id) ON DELETE CASCADE,
        user_id uuid NOT NULL REFERENCES users(id),
        role text NOT NULL CHECK (role IN ('owner', 'admin', 'trip_organizer')),
        status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
        created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        revoked_at timestamptz,
        revoked_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX organizer_memberships_one_active_owner
      ON organizer_memberships (organizer_id)
      WHERE role = 'owner' AND status = 'active'
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX organizer_memberships_one_active_user
      ON organizer_memberships (organizer_id, user_id)
      WHERE status = 'active'
    `);
    await queryRunner.query(`
      CREATE INDEX organizer_memberships_user_active
      ON organizer_memberships (user_id, organizer_id)
      WHERE status = 'active'
    `);

    await queryRunner.query(`
      CREATE TABLE organizer_invitations (
        id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        kind text NOT NULL CHECK (kind IN ('club_membership', 'trip_leader', 'ownership_transfer')),
        organizer_id uuid NOT NULL REFERENCES organizers(id) ON DELETE CASCADE,
        trip_id uuid REFERENCES trips(id) ON DELETE CASCADE,
        role text NOT NULL CHECK (role IN ('owner', 'admin', 'trip_organizer', 'trip_leader')),
        invitee_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
        invitee_email text,
        invitee_telegram_username text,
        token_hash text NOT NULL UNIQUE,
        is_primary boolean NOT NULL DEFAULT false,
        is_public boolean NOT NULL DEFAULT true,
        can_manage boolean NOT NULL DEFAULT false,
        invited_by_user_id uuid NOT NULL REFERENCES users(id),
        status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'revoked', 'expired')),
        expires_at timestamptz NOT NULL,
        accepted_at timestamptz,
        accepted_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
        revoked_at timestamptz,
        revoked_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        CHECK (
          (kind = 'trip_leader' AND trip_id IS NOT NULL)
          OR (kind <> 'trip_leader' AND trip_id IS NULL)
        )
      )
    `);
    await queryRunner.query(
      `CREATE INDEX organizer_invitations_invitee_user_idx ON organizer_invitations (invitee_user_id) WHERE invitee_user_id IS NOT NULL`
    );
    await queryRunner.query(
      `CREATE INDEX organizer_invitations_pending_expiry_idx ON organizer_invitations (expires_at) WHERE status = 'pending'`
    );

    await queryRunner.query(`
      CREATE TABLE trip_leaders (
        id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        trip_id uuid NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
        person_organizer_id uuid NOT NULL REFERENCES organizers(id) ON DELETE CASCADE,
        status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'revoked')),
        is_primary boolean NOT NULL DEFAULT false,
        is_public boolean NOT NULL DEFAULT true,
        can_manage boolean NOT NULL DEFAULT false,
        source text NOT NULL DEFAULT 'native' CHECK (source IN ('native', 'telegram_import', 'manual')),
        invited_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
        accepted_at timestamptz,
        revoked_at timestamptz,
        revoked_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX trip_leaders_one_active_person
      ON trip_leaders (trip_id, person_organizer_id)
      WHERE status = 'active'
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX trip_leaders_one_active_primary
      ON trip_leaders (trip_id)
      WHERE status = 'active' AND is_primary = true
    `);
    await queryRunner.query(`
      CREATE INDEX trip_leaders_person_active
      ON trip_leaders (person_organizer_id, trip_id)
      WHERE status = 'active' AND can_manage = true
    `);

    await queryRunner.query(`
      CREATE TABLE organizer_external_identities (
        id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        organizer_id uuid NOT NULL REFERENCES organizers(id) ON DELETE CASCADE,
        provider text NOT NULL CHECK (provider IN ('telegram_user', 'telegram_channel', 'website', 'vk')),
        external_id text NOT NULL,
        handle text,
        normalized_url text,
        is_verified boolean NOT NULL DEFAULT false,
        verified_at timestamptz,
        metadata jsonb NOT NULL DEFAULT '{}',
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (provider, external_id)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX organizer_external_identities_handle_idx ON organizer_external_identities (handle) WHERE handle IS NOT NULL`
    );

    await queryRunner.query(`
      CREATE TABLE organizer_aliases (
        id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        organizer_id uuid NOT NULL REFERENCES organizers(id) ON DELETE CASCADE,
        kind text NOT NULL CHECK (kind IN ('telegram_username', 'display_name', 'url')),
        value_normalized text NOT NULL,
        source_id uuid REFERENCES import_sources(id) ON DELETE SET NULL,
        valid_from timestamptz NOT NULL,
        valid_to timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(
      `CREATE INDEX organizer_aliases_value_normalized ON organizer_aliases (value_normalized)`
    );

    await queryRunner.query(`
      CREATE TABLE organizer_claim_requests (
        id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        organizer_id uuid NOT NULL REFERENCES organizers(id) ON DELETE CASCADE,
        requester_user_id uuid NOT NULL REFERENCES users(id),
        method text NOT NULL CHECK (method IN ('telegram_chat_member', 'verification_code', 'manual')),
        status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
        provider text,
        external_id text,
        evidence jsonb NOT NULL DEFAULT '{}',
        reviewed_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
        reviewed_at timestamptz,
        decision_comment text,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(
      `CREATE INDEX organizer_claim_requests_pending_idx ON organizer_claim_requests (created_at) WHERE status = 'pending'`
    );

    await queryRunner.query(`
      CREATE TABLE audit_events (
        id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        actor_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
        organizer_id uuid REFERENCES organizers(id) ON DELETE SET NULL,
        trip_id uuid REFERENCES trips(id) ON DELETE SET NULL,
        action text NOT NULL,
        target_type text NOT NULL,
        target_id text,
        request_id text,
        metadata jsonb NOT NULL DEFAULT '{}',
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(
      `CREATE INDEX audit_events_organizer_created ON audit_events (organizer_id, created_at DESC)`
    );
    await queryRunner.query(
      `CREATE INDEX audit_events_trip_created ON audit_events (trip_id, created_at DESC)`
    );
    await queryRunner.query(
      `CREATE INDEX audit_events_actor_created ON audit_events (actor_user_id, created_at DESC)`
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE audit_events`);
    await queryRunner.query(`DROP TABLE organizer_claim_requests`);
    await queryRunner.query(`DROP TABLE organizer_aliases`);
    await queryRunner.query(`DROP TABLE organizer_external_identities`);
    await queryRunner.query(`DROP TABLE trip_leaders`);
    await queryRunner.query(`DROP TABLE organizer_invitations`);
    await queryRunner.query(`DROP TABLE organizer_memberships`);

    await queryRunner.query(`
      ALTER TABLE imported_posts
        DROP COLUMN organizer_resolution,
        DROP COLUMN attribution_status,
        DROP COLUMN attribution_reviewed_by_user_id,
        DROP COLUMN attribution_reviewed_at
    `);
    await queryRunner.query(`
      ALTER TABLE trips
        DROP COLUMN created_by_user_id,
        DROP COLUMN import_source_id,
        DROP COLUMN management_mode,
        DROP COLUMN source_sync_mode
    `);
    await queryRunner.query(`
      ALTER TABLE import_sources
        DROP COLUMN external_id,
        DROP COLUMN attribution_mode,
        DROP COLUMN default_organizer_id
    `);
    await queryRunner.query(`
      ALTER TABLE organizers
        DROP COLUMN avatar_url,
        DROP COLUMN city_id,
        DROP COLUMN verified_at,
        DROP COLUMN claimed_at,
        DROP COLUMN archived_at
    `);
  }
}
