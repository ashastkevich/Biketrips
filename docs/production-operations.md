# Production operations

This document is the operational memory for BikeTrips production deployment.
Keep it current when deployment, hosting, email, or infrastructure changes.

## Development and release workflow

Development happens locally on this machine. Local changes must stay local until
they are intentionally committed and pushed.

Production is updated only from the remote GitHub `main` branch:

1. Develop locally.
2. Run local checks, at minimum:

   ```bash
   npm run typecheck
   npm test
   ```

3. Commit the change.
4. Push to `origin main`.
5. GitHub Actions runs `.github/workflows/deploy.yml`.
6. The production server pulls `origin/main`, builds, runs migrations, and
   restarts services.

Do not edit production source files as a long-term fix. Temporary server edits
are acceptable for emergency verification, but the fix must be committed and
pushed to `origin/main` so the next deploy does not revert it.

## Production server

- Provider: Selectel cloud server.
- Public IP: `135.106.155.78`.
- Telegram WireGuard gateway: `89.22.235.94` (Aeza, Helsinki; replaced the
  failed `46.226.161.171` gateway in October 2026).
- Public web URL: `https://biketrips.ru`.
- Alternate web URL: `https://www.biketrips.ru`.
- Public backend health URL: `https://biketrips.ru/backend/health`.
- OS: Ubuntu 24.04 LTS.
- Node.js: 24.x from the NodeSource apt repository
  (`/etc/apt/sources.list.d/nodesource.sources`, `node_24.x` since
  2026-10-11; the `node_22.x` file is kept at
  `/root/nodesource.sources.bak-2026-10-11`). Keep it in sync with `.nvmrc` and
  the CI `node-version`.
- Size: 2 vCPU, 4 GB RAM, 32 GB NVMe SSD.
- SSH access used during setup: `root@135.106.155.78`.
- Deploy user: `deploy`.
- App directory: `/srv/biketrips/app`.
- Server deploy script: `/usr/local/bin/biketrips-deploy`.
- Production env file: `/etc/biketrips/biketrips.env`.
- Production Compose file: `/srv/biketrips/docker-compose.production.yml`.
- Production stack service: `biketrips-stack.service`.

Open inbound ports are intentionally minimal:

- `22/tcp` for SSH.
- `80/tcp` for HTTP redirect to HTTPS.
- `443/tcp` for HTTPS.

Telegram Bot API traffic from the production server is routed through a
WireGuard tunnel to the foreign gateway at `89.22.235.94`. The tunnel uses
`wg0` with production server address `10.66.66.2/32` and gateway address
`10.66.66.1/24`. The production server keeps its normal default route through
`eth0`; only Telegram IPv4 ranges and the Anthropic API range
(`160.79.104.0/23`, used by the Telegram trip import) are routed through `wg0`.
The production `wg0.conf` uses `Table = off` with one `PostUp`/`PostDown` route
per range; the server has no global IPv6, so no IPv6 routes are needed.

### Telegram gateway setup

The gateway is a plain Ubuntu 24.04 VPS outside Russia with root SSH access by
key. Its WireGuard config lives in `/etc/wireguard/wg0.conf`:

- `Address = 10.66.66.1/24`, `ListenPort = 51820` (UDP).
- One peer: the production server public key with `AllowedIPs = 10.66.66.2/32`.
- `PostUp` rules MASQUERADE `10.66.66.0/24` out of the public interface and
  allow forwarding from `wg0` only to Telegram ranges (`149.154.160.0/20`,
  `91.108.4.0/22`, `91.108.8.0/22`, `91.108.12.0/22`, `91.108.16.0/22`,
  `91.108.20.0/22`, `91.108.56.0/22`) and the Anthropic API inbound range
  (`160.79.104.0/23`, added 2026-10-24); other forwarded traffic is dropped.
- `net.ipv4.ip_forward = 1` in `/etc/sysctl.d/99-wireguard.conf`.
- `wg-quick@wg0.service` is enabled.

To replace the gateway, set up a new host the same way, then on production
change only the `[Peer]` `PublicKey` and `Endpoint` in
`/etc/wireguard/wg0.conf`, restart `wg-quick@wg0`, and check `wg show wg0` for
a recent handshake.

Before buying a gateway, check reachability from production: some foreign IPs
answer ping but have TCP/UDP from the Selectel server dropped on the Russian
side (this happened with `185.103.103.237`). Test with
`timeout 5 bash -c "</dev/tcp/<ip>/22"` from production.

HTTPS is enabled through Let's Encrypt/certbot for `biketrips.ru` and
`www.biketrips.ru`. The certificate is stored under
`/etc/letsencrypt/live/biketrips.ru/` and certbot's system timer handles
automatic renewal.

### Telegram link previews do not work

Telegram cannot fetch biketrips.ru pages, so links pasted into Telegram show no
preview (title, description or image). Checked on 2026-10-28: while a fresh
link (`/trips/...?tg=2`) was sent in Telegram, `tcpdump` on production saw no
inbound connections from Telegram ranges and nginx logged no request for that
URL. The requests are dropped before they reach the server (the same blocking
that forces the bot through the gateway), and the wg0 routing is not involved.
The pages themselves are fine: `og:image` tags and JPEG covers
(`/api/trips/<id>/cover-image?format=jpeg`) load for outside checkers such as
opengraph.xyz, and VK/WhatsApp/search engines are expected to work.

Deferred options if Telegram previews become important:

- GeoDNS: resolve biketrips.ru to the foreign gateway for non-Russian
  resolvers and reverse-proxy those requests to production over wg0. Needs a
  DNS provider with geo answers, nginx and a certificate on the gateway, and
  makes the gateway a point of failure for all foreign visitors (Googlebot too).
- For messages our own bot sends, attach the cover as a photo instead of
  relying on a link preview. This does not help links pasted by users.

Note: `TelegramBot (like TwitterBot)` lines in the nginx log may be manual
checks with that user agent; real Telegram requests never arrived.

## Production services

Production runs on one virtual machine:

- `biketrips-web.service`: Next.js web app on `127.0.0.1:3000`.
- `biketrips-api.service`: NestJS API on `127.0.0.1:4000`.
- `biketrips-stack.service`: starts the production Docker Compose stack for
  PostgreSQL and Redis before API/web services start.
- `biketrips-bot.service`: Telegram bot worker. It handles Telegram deep-link
  login confirmations through long polling and should stay active when
  `TELEGRAM_BOT_TOKEN` is configured.
- `wg-quick@wg0.service`: WireGuard tunnel used by the bot worker to reach the
  Telegram Bot API from the Russian production server.
- `nginx.service`: reverse proxy.
- Docker containers:
  - `biketrips-postgres`, bound to `127.0.0.1:5432`.
  - `biketrips-redis`, bound to `127.0.0.1:6379`.

Nginx routes (`/etc/nginx/sites-enabled/biketrips`):

- `/` proxies to Next.js.
- `/backend/` proxies to the NestJS API.
- Next.js owns its own `/api/...` route handlers, so do not proxy all `/api`
  traffic directly to NestJS.
- `/_next/static/` and `/img/` are served by nginx straight from disk
  (`/srv/biketrips/app/apps/web/.next/static/` and `.../public/img/`) with
  `Cache-Control: public, max-age=31536000, immutable`, so they never reach
  Node.js.
- HTTPS listeners use HTTP/2 (`listen 443 ssl http2;`, the nginx 1.24 syntax).
  `gzip_types` in the server block covers CSS, JS, JSON and SVG served from
  disk; Next.js compresses its own proxied responses.

Performance-related part of the server block, added on 2026-10-11 (the
pre-change file is kept at `/root/biketrips.nginx.bak-2026-10-11`):

```nginx
gzip_vary on;
gzip_types text/css application/javascript application/json image/svg+xml;

# Module workers (e.g. MapLibre) must be served as JavaScript; mime.types has no .mjs.
location ~ ^/_next/static/(.+\.mjs)$ {
    alias /srv/biketrips/app/apps/web/.next/static/$1;
    default_type application/javascript;
    types { }
    add_header Cache-Control "public, max-age=31536000, immutable";
    access_log off;
}

location /_next/static/ {
    alias /srv/biketrips/app/apps/web/.next/static/;
    add_header Cache-Control "public, max-age=31536000, immutable";
    access_log off;
}

location /img/ {
    alias /srv/biketrips/app/apps/web/public/img/;
    add_header Cache-Control "public, max-age=31536000, immutable";
    access_log off;
}

listen [::]:443 ssl http2 ipv6only=on; # managed by Certbot
listen 443 ssl http2; # managed by Certbot
```

The `.mjs` rule was added later the same day for the MapLibre 6 worker (the
file before it is at `/root/biketrips.nginx.bak-2026-10-11-mjs`). Without it
nginx serves `.mjs` as `application/octet-stream` and browsers refuse to start
the map worker.

After editing nginx, always run `nginx -t` before `systemctl reload nginx`.

Useful production checks:

```bash
ssh root@135.106.155.78 'systemctl is-active docker.service nginx.service biketrips-stack.service biketrips-api.service biketrips-web.service biketrips-bot.service wg-quick@wg0.service'
ssh root@135.106.155.78 'curl -sS https://biketrips.ru/backend/health'
ssh root@135.106.155.78 'curl -4 -sS -o /dev/null -w "%{http_code}\n" https://api.telegram.org'
ssh root@135.106.155.78 'wg show wg0'
ssh root@135.106.155.78 'docker ps --format "table {{.Names}}\t{{.Status}}\t{{.Ports}}"'
ssh root@135.106.155.78 'cd /srv/biketrips/app && sudo -u deploy git log -1 --oneline'
```

## GitHub Actions deployment

Workflow file:

- `.github/workflows/deploy.yml`

The workflow runs on push to `main` and can also be started manually with
`workflow_dispatch`. It connects over SSH as `deploy` and runs:

```bash
sudo /usr/local/bin/biketrips-deploy "$GITHUB_SHA"
```

Required GitHub Actions secrets:

- `SERVER_HOST`: production host, currently `135.106.155.78`.
- `SERVER_USER`: currently `deploy`.
- `SERVER_SSH_KEY`: private SSH key whose public key is in
  `/home/deploy/.ssh/authorized_keys`.

Install the reviewed `ops/deploy/biketrips-deploy` as root-owned
`/usr/local/bin/biketrips-deploy` (0755) before enabling this workflow.
The command checks the supplied revision against origin/main, builds a separate
directory, and verifies the revision again. PostgreSQL and Redis must be running.
After stopping application services it takes and verifies a fresh backup.

For the first switch from migration 21, the script runs preflight, clones the
stopped database, migrates the clone, compares it with the original and boots
the compiled API context without the importer. It renames the databases and
switches application directories only after validation. The original database
and application directory are kept under timestamped names. Release reports
are under `/var/backups/biketrips/release-<UTC stamp>`. Subsequent releases
migrate in place after backup. No automatic rollback is attempted after
opening the services to writes. See [the first switch runbook](organizer-access-switch-runbook.md)
before recovery. Review retention of previous builds and databases after acceptance.

The env file must be loaded before `npm run build` because Next.js inlines
`NEXT_PUBLIC_*` variables into the browser bundle at build time. Runtime
`EnvironmentFile` settings alone are not enough for public client-side values
such as `NEXT_PUBLIC_MAPTILER_API_KEY`.

The production VM is configured for reboot recovery:

- `docker.service`, `nginx.service`, `biketrips-stack.service`,
  `biketrips-api.service`, `biketrips-web.service`, and
  `biketrips-bot.service` are enabled in systemd.
- `biketrips-api.service` and `biketrips-web.service` depend on
  `biketrips-stack.service`, so PostgreSQL and Redis are started before the app.
- PostgreSQL and Redis containers use Docker `restart: unless-stopped`.

## Production environment

Real production values live only on the server and in GitHub Actions secrets.
Do not commit real secrets.

Important env names:

- `NODE_ENV=production`
- `WEB_PORT=3000`
- `API_PORT=4000`
- `NEXT_PUBLIC_API_URL=https://biketrips.ru/backend`
- `API_INTERNAL_URL=http://127.0.0.1:4000`
- `API_CORS_ORIGIN=https://biketrips.ru`
- `DATABASE_URL`
- `REDIS_URL`
- `JWT_SECRET`
- `EMAIL_CODE_SECRET`
- `EMAIL_FROM`
- `UNISENDER_API_URL`
- `UNISENDER_API_KEY`
- `NEXT_PUBLIC_MAPTILER_API_KEY`
- `DADATA_API_KEY`
- `TELEGRAM_BOT_TOKEN`
- `TELEGRAM_LOGIN_SECRET`
- `NEXT_PUBLIC_TELEGRAM_BOT_USERNAME`
- `ANTHROPIC_API_KEY`, `TRIP_IMPORT_ENABLED`, `TRIP_IMPORT_INTERVAL_MINUTES`
  (Telegram channel import, see below)

## Telegram channel import

The API imports ride announcements from public Telegram channels listed in the
`import_sources` table (seeded with `@MskVelo`). Every
`TRIP_IMPORT_INTERVAL_MINUTES` (default 120) it reads the channel through the
`https://t.me/s/<channel>` web preview, extracts trips from new or edited posts
with Claude Haiku (`ANTHROPIC_API_KEY`) and puts them into the moderation
queue. Admins see the log and can start a run at `/admin/imports`.

- The scheduler runs only with `TRIP_IMPORT_ENABLED=true` and a non-empty
  `ANTHROPIC_API_KEY`.
- Network: the Anthropic API does not serve requests from Russian IP
  addresses, so `160.79.104.0/23` is routed through `wg0` and allowed on the
  gateway. `t.me` and the cover image CDN `cdn*.telesco.pe` are in
  `149.154.160.0/20`, already routed through `wg0`. Check from production:
  `curl -4 -sS -o /dev/null -w "%{http_code}\n" https://api.anthropic.com/v1/models`
  must return `401` (reachable, no key); `403` means the request left from the
  Russian IP.
- Imported trips are organized by a channel organizer (`organizers.kind =
  'channel'`) owned by the system user "Импорт BikeTrips", which has no email or
  Telegram and cannot sign in. Sign-up on the site is disabled for them; the
  trip page links to the organizer's chat or the post.

Production Telegram login uses bot long polling through WireGuard because
Telegram webhook delivery to the Russian production server is blocked by
network policy.

## Email delivery

Production email login codes are sent through the UniSender transactional Web
API over HTTPS:

- Default endpoint:
  `https://goapi.unisender.ru/ru/transactional/api/v1/email/send.json`.
- API key env: `UNISENDER_API_KEY`.
- The code supports `SMTP_PASSWORD` as a compatibility fallback for the API key,
  but prefer explicit `UNISENDER_API_KEY` for new configuration.

Do not rely on SMTP from the Selectel VM. Selectel blocks outbound SMTP ports
`25`, `465`, and `587`, which caused email login requests to hang before the app
was switched to the UniSender HTTPS API.

If email login fails:

1. Check API logs:

   ```bash
   ssh root@135.106.155.78 'journalctl -u biketrips-api.service -n 120 --no-pager'
   ```

2. Check HTTPS connectivity to UniSender from the server.
3. Check the UniSender API response logged by `[BikeTrips] UniSender email
   delivery failed`.

## Backups

Nightly backups of the database and uploaded files (cover images, GPX routes)
run on the production server. Sources live in `ops/backup/`; the server copies
are installed by hand (they are not part of the deploy script):

- `ops/backup/biketrips-backup.sh` -> `/usr/local/bin/biketrips-backup`
- `ops/backup/biketrips-backup.service` and `.timer` -> `/etc/systemd/system/`

The timer runs at 00:30 UTC (03:30 Moscow time). Each run writes
`/var/backups/biketrips/daily/<UTC timestamp>/` (root-only, mode 700) with:

- `database.dump`: `pg_dump --format=custom` of the app database, checked with
  `pg_restore --list` before it is kept;
- `storage.tar.gz`: `/srv/biketrips/storage` (cover images and route files);
- `SHA256SUMS`.

Retention: 14 daily, 8 weekly (Sunday runs) and 12 monthly (runs on the 1st)
copies. Weekly and monthly copies are hard links, so they take no extra space.

Useful commands:

```bash
ssh root@135.106.155.78 'systemctl list-timers biketrips-backup.timer --no-pager'
ssh root@135.106.155.78 'journalctl -u biketrips-backup.service -n 20 --no-pager'
ssh root@135.106.155.78 'systemctl start biketrips-backup.service'   # backup now
ssh root@135.106.155.78 'ls /var/backups/biketrips/daily'
```

Restoring (stop writers first so nothing changes mid-restore):

```bash
ssh root@135.106.155.78
cd /var/backups/biketrips/daily/<timestamp> && sha256sum -c SHA256SUMS
systemctl stop biketrips-api biketrips-web biketrips-bot
docker exec biketrips-postgres psql -U biketrips -d postgres \
  -c "DROP DATABASE biketrips" -c "CREATE DATABASE biketrips OWNER biketrips"
docker exec -i biketrips-postgres pg_restore -U biketrips -d biketrips \
  --no-owner --exit-on-error < database.dump
# Database-level settings are not in the dump; the DisableJit migration is
# already recorded as applied, so set it again by hand.
docker exec biketrips-postgres psql -U biketrips -d postgres \
  -c "ALTER DATABASE biketrips SET jit = off"
tar -C /srv/biketrips -xzf storage.tar.gz
chown -R deploy:deploy /srv/biketrips/storage
systemctl start biketrips-api biketrips-web biketrips-bot
```

To check a backup without touching production data, restore it into a scratch
database (`CREATE DATABASE biketrips_restore_check`), compare row counts with
the live database, then drop it. This was done when backups were set up on
2026-10-11: all 13 tables matched.

## Known production notes

- The site now runs over HTTPS on `biketrips.ru`. The web route handlers use the
  incoming request protocol to decide the cookie `secure` flag, so session
  cookies are secure on the HTTPS domain while still behaving correctly in local
  HTTP development.
- Since 2026-10-11 `biketrips-api.service` runs the compiled build built by the
  deploy script, from `WorkingDirectory=/srv/biketrips/app`:

  ```bash
  /usr/bin/node apps/api/dist/index.js
  ```

  Singular entity relations are typed as `Relation<...>` so the compiled ESM
  output has no `OrganizerEntity`/`UserEntity` import cycle; keep using
  `Relation<>` for new `@ManyToOne`/`@OneToOne` properties. `@biketrips/domain`
  is still loaded as TypeScript source, which relies on Node's built-in type
  stripping (Node 22.18+; production runs Node 24). The previous `npx tsx` unit is kept at
  `/root/biketrips-api.service.bak-2026-10-11`.
- Postgres JIT is disabled for the app database (migration `DisableJit`). With
  JIT on, every trip lookup by slug spent about 300 ms compiling a 2 ms query,
  because small tables without statistics look huge to the planner.
- Backups exist only on the production server's own disk; see
  [Backups](#backups). An off-server copy is still to be set up.
- `apps/bot` exits successfully only when `TELEGRAM_BOT_TOKEN` is missing or
  left as a placeholder. In production it should stay active and use long
  polling through the WireGuard tunnel.
