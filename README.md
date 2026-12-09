# Olectra IoT TCP Gateway

A Node.js TCP ingestion service and authenticated live management console, implemented from `iot_tcp_server_management_dashboard_architecture.md`.

- Raw TCP on port **9000**, dashboard/API/Socket.IO on **3000**.
- PostgreSQL pool (20 connections), durable session history and hexadecimal raw payload capture.
- Live connection table, search, traffic chart, cumulative counters, payload inspection, and administrative disconnect.
- Database-backed users with salted scrypt password hashes, eight-hour HttpOnly sessions, login throttling, same-origin mutations, and WebSocket authentication.
- Bounded ingestion through per-socket read backpressure, ordered persistence, and graceful shutdown.

## Database target and startup

Use the existing remote PostgreSQL server **10.20.1.111:5432**, database **OX2**, schema **iot_tcp_gateway**, role **iot_tcp_gateway**. No local database is required or started. The schema keeps gateway records separate from other application tables. All existing local gateway records were migrated.

The deployed connection uses `ip-10-20-1-111.ap-south-1.compute.internal` (resolves to 10.20.1.111) to match the server certificate. TLS verifies the server using `/etc/iot-gateway-db-ca.crt`. Runtime secrets are in `/etc/iot-gateway.env`; do not copy credentials into source control.

For another deployment, obtain the database credentials and trusted server certificate from the administrator, then configure `.env` from `.env.example`. Do not create a local PostgreSQL instance. The remote schema is already initialized; do not create duplicate tables in `public`.

```bash
npm ci
# Configure .env with remote database credentials; provision a console user as described below.
npm start
```

Alternatively, `docker compose up --build -d` runs only the gateway and connects to the remote server. Set `DB_CA_CERT_PATH` to the trusted certificate file on the Docker host. Open http://localhost:3000 for local access (set COOKIE_SECURE=false only when using plain HTTP); the deployed HTTPS configuration uses secure cookies.

For sample devices:

```bash
npm run simulate -- 100
```

The simulator sends sample JSON every two seconds. Ctrl+C closes its connections. TCP chunks may split or combine device messages; chunk counts are not packet or message counts.

## Checks

```bash
npm test
```

Tests use actual loopback TCP sockets and a controlled database adapter to verify delayed session creation, immediate ingress/close, ordered writes, raw byte fidelity, 100 concurrent clients, admin disconnects, and database failure cleanup. They do not replace testing against PostgreSQL or load testing on deployment hardware.

## Deployment

`deploy/nginx.conf` provides HTTPS reverse proxying for `iot.olectra.com`, including Socket.IO upgrades. Provision the referenced TLS certificates before enabling it. Set `COOKIE_SECURE=true` behind HTTPS. TCP 9000 is exposed directly; an optional stream example uses internal port 9001 to avoid the port collision in the architecture sample. A TCP stream proxy hides source addresses; PROXY protocol is not implemented.

For systemd, create an `iot-gateway` service account, install the project/dependencies in `/opt/TCPServer`, copy environment settings to `/etc/iot-gateway.env` (readable by the service account only), and install `deploy/iot-tcp-gateway.service`. Adjust `ExecStart` if Node is installed elsewhere. Apply the schema before starting the service. `deploy/sysctl.conf` contains optional host tuning; no system settings are applied by this project.

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now iot-tcp-gateway
```

## API

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/health` | Database readiness; no authentication |
| POST | `/api/login` | `{ "username": "…", "password": "…" }` |
| POST | `/api/logout` | Invalidate console session |
| GET | `/api/me` | Current administrator |
| GET | `/api/stats` | Active connections and process counters |
| POST | `/api/connections/:id/disconnect` | Close a device socket |
| GET | `/api/sessions` | Latest 100 persisted sessions |
| GET | `/api/payloads` | Latest 100 received chunks |

All `/api` routes except login require the session cookie. Socket.IO emits `stats_update` once per second and immediately on console connection. Historical tabs refresh on demand. Counters reset when the process restarts; received-byte totals do not decrease when devices disconnect. Outbound bytes stay zero because the gateway does not send protocol acknowledgements or commands.

## Operational boundaries

This is a single-process gateway; do not use multiple replicas without externalizing authentication and connection routing. `MAX_CONNECTIONS` defaults to 10,000; the included test verifies 100, not 10,000. Database writes pause each device's reads rather than building an unlimited ingestion queue. On a database write failure the affected socket closes; there is no durable retry queue. Device retry behavior determines recovery of uncommitted bytes. Session totals are finalized on normal closure. On the single-process deployment, startup reconciles historical sessions left unclosed by forced crashes before accepting new connections. Disable startup reconciliation before introducing multiple gateway processes.

Authentication users and sessions are stored in remote PostgreSQL. Sessions expire after eight hours and survive service restarts. The device listener accepts raw, unencrypted and unauthenticated TCP as specified; deploy on an appropriate device network. AIS-Core now provides separate durable parsing, onboarding and optional raw retention (see below). Raw partitioning, TLS/authentication for devices, and multi-node coordination require follow-up design for production volume.

## Current EC2 deployment

Deployed on this instance with Node.js 22 at `/opt/node-v22.23.4`, remote PostgreSQL at 10.20.1.111 (OX2), and the `iot-tcp-gateway` systemd service. Dashboard: https://iot.olectra.com. The service starts automatically at boot.

- Service environment: `/etc/iot-gateway.env` (root-only).
- Administrator accounts: `OX2.iot_tcp_gateway.console_users`; sessions: `OX2.iot_tcp_gateway.console_sessions`. No plaintext administrator password is retained in runtime configuration or the legacy credential reference file.
- Active Nginx configuration: `/etc/nginx/sites-available/iot-files`. Existing `/files/` and `/project-docs/` routes remain protected.
- HTTP port 3000 binds to loopback; TCP 9000 listens on all IPv4 interfaces. Local PostgreSQL is stopped and disabled; existing local data files are retained as an inactive fallback, not used by the gateway.

```bash
sudo systemctl status iot-tcp-gateway
sudo journalctl -u iot-tcp-gateway -n 50 --no-pager
sudo systemctl restart iot-tcp-gateway
```

Deployment checks passed for HTTPS, administrator login/logout, authenticated live stats, real TCP ingestion into PostgreSQL, and session finalization. One identifiable deployment smoke-test payload remains in history. External device connectivity must be checked from the device network.

## Administrator accounts and password changes

Accounts are stored on **10.20.1.111**, database **OX2**, in **iot_tcp_gateway.console_users**. Passwords are salted scrypt hashes; they cannot be read back as plaintext. Eight-hour login sessions are stored in **iot_tcp_gateway.console_sessions**, with SHA-256 hashes of cookie tokens. Logout, expiry, disabling a user, and password reset invalidate access. Login attempts are throttled in process memory.

To set/reset an administrator password on the deployed EC2 host (minimum 8 characters), use Bash:

```bash
cd /opt/TCPServer
sudo -v
read -rsp 'New administrator password: ' gateway_password
printf '\n'
printf '%s' "$gateway_password" | sudo -n /usr/local/bin/node --env-file=/etc/iot-gateway.env scripts/set-admin.js admin
unset gateway_password
```

This updates the database and revokes that user's sessions without restarting the TCP gateway. The original `admin` account has the administrator role. Other accounts default to the user role. The command creates a missing account; existing disabled accounts stay disabled. Regular users retain read-only gateway dashboard access, but cannot disconnect devices or list/create console users.

For a new environment, apply `npm run migrate` first, then pipe a password to `node --env-file=.env scripts/set-admin.js admin`. Database credentials remain deployment secrets in the environment; console passwords are no longer configured with ADMIN_PASSWORD.

## User management

Sign in as `admin`, then select **User management** in the sidebar. The page lists accounts and lets the administrator add a username and password (8–1024 characters). New accounts always have the `user` role. Passwords are stored only as salted hashes in the remote database.

`GET /api/users` and `POST /api/users` require an authenticated account whose database role is `admin`; other users receive HTTP 403 even when calling the API directly. Usernames are unique and accept letters, numbers, dots, underscores and hyphens. Creation cannot grant administrator privileges. Roles are checked from the database on every request.

## AIS-Core integration

Fleet portal: **https://iot.olectra.com/ais/**, linked from the gateway sidebar.
It uses this console's existing login cookie and database-backed roles. Raw device
traffic stays on TCP 9000. The separately supervised `ais-core-bridge` worker in
`/opt/ais_core` reconstructs stored chunks and writes validated telemetry to
`OX2.ais_core`. Unknown/disabled devices wait for administrator onboarding.

Administrators can onboard/edit vehicles, configure both battery sources and I/O
recording, retry processing failures, and enable raw retention. Raw retention is
disabled until configured; incomplete/unprocessed/retryable data is preserved.
See `/opt/ais_core/README.md` for processing semantics and deployment details.

The gateway now applies configurable first-data/idle timeouts, per-IP connection
quotas, and per-socket token-bucket traffic limits. Defaults are 60 seconds before
first data, one hour idle after data, 1,000 connections/IP, 64 KiB/s sustained and
256 KiB burst. Tune for the actual fleet/APN. Source addresses for console login
throttling are accepted only through the trusted loopback reverse proxy.
Administrative disconnect now requires an administrator role.
