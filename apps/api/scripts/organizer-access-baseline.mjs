// Stable row order and fixed session timezone make logical comparisons independent
// of dump order and server timezone. Only aggregate checksums leave PostgreSQL.
export async function organizerBaseline(client) {
  await client.query("SET LOCAL TIME ZONE 'UTC'");
  const { rows } = await client.query(`
    SELECT
      (SELECT md5(coalesce(string_agg(to_jsonb(p)::text, '|' ORDER BY id), '')) FROM trip_participants p) participants,
      (SELECT md5(coalesce(string_agg(to_jsonb(w)::text, '|' ORDER BY id), '')) FROM waitlist_entries w) waitlist,
      (SELECT md5(coalesce(string_agg(to_jsonb(f)::text, '|' ORDER BY id), '')) FROM route_files f) routes,
      (SELECT md5(coalesce(string_agg(jsonb_build_array(id, trip_id, source_id, url, text_hash, extraction, status)::text,
        '|' ORDER BY id), '')) FROM imported_posts) posts,
      (SELECT md5(coalesce(string_agg(jsonb_build_array(id, public_slug, start_at, status, moderation_status, cover_image,
        external_registration_url, source_url, source)::text, '|' ORDER BY id), '')) FROM trips) trips,
      (SELECT md5(coalesce(string_agg(id::text, '|' ORDER BY id), '')) FROM users WHERE role = 'admin') admins,
      (SELECT md5(coalesce(string_agg(id::text || ':' || user_id::text, '|' ORDER BY id), ''))
        FROM organizers WHERE kind IN ('person','club') AND is_claimed) owners
  `);
  return rows[0];
}
