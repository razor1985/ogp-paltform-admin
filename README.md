# OGP Platform Admin (Standalone)

Admin web UI + API for managing the OGP platform (nodes/services, customers, keys, domains, logs, health, billing).

## Local dev

```bash
npm install
npm run dev
```

- UI (Vite): http://localhost:5173
- API: http://localhost:3001/api

## Customer gateway (execute any allowed contract)

The server exposes customer-facing APIs under `/api/customer/*`. These are protected by **Token Authority** Bearer tokens (not admin cookie auth).

### Required upstreams

- `OGP_TOKEN_AUTHORITY_URL` (Token verification)
- `OGP_CONTRACTS_URL` (Contracts service: catalog/registry/execute)

Optional (only if you want customer domain manifests sourced from Domain Registry):

- `OGP_DOMAIN_REGISTRY_URL`

### Endpoints

- `GET /api/customer/domains` → returns allowed domain manifests (based on the customer’s licensed/shared domains + active domain releases)
- `GET /api/customer/contracts/catalog` → proxies to Contracts `/api/contracts/catalog` (supports `?domains=a,b` filtering)
- `GET /api/customer/contracts/registry` → proxies to Contracts `/api/contracts/registry`
- `POST /api/customer/tx/execute` → executes any allowed contract (requires scope `platform:tx_submit`)
- `GET /api/customer/tx/audit` → returns this customer’s tx audit log entries (prefers scope `platform:tx_audit_read`, also allows `platform:tx_read`)

`POST /api/customer/tx/execute` supports optional idempotency via request header `Idempotency-Key` (or `x-ogp-idempotency-key`).

### Quick smoke flow (curl)

1) Mint a customer token that includes `platform:tx_submit`:

```bash
curl -sS -X POST http://localhost:8080/api/customer-access/token \
	-H 'Content-Type: application/json' \
	-d '{"customerId":"<customerId>","scopes":["platform:tx_submit"],"label":"dev","validTo":null}'
```

2) Use that token to list allowed domains:

```bash
export CUSTOMER_TOKEN='<paste token here>'
curl -sS http://localhost:8080/api/customer/domains \
	-H "Authorization: Bearer $CUSTOMER_TOKEN"
```

3) Execute a contract through the gateway (example payload shape; contract-specific fields vary):

```bash
curl -sS -X POST http://localhost:8080/api/customer/tx/execute \
	-H "Authorization: Bearer $CUSTOMER_TOKEN" \
	-H 'Content-Type: application/json' \
	-H 'Idempotency-Key: example-1' \
	-d '{"orgId":"<orgId>","contractId":"<domain>.<orgId>.<contract>","contract_version":"v1","action":"<action>","payload":{}}'
```

If the Contracts service supports receipts, the response will include `__receipt` (e.g. block id + contract hash/version) for end-to-end correlation.

### Tuning

- `OGP_CUSTOMER_TX_MAX_REQ_PER_MIN` (default: `120`)
- `OGP_CUSTOMER_TX_IDEMPOTENCY_TTL_MS` (default: `300000`)

### Production checklist

- Set `NODE_ENV=production`.
- Set **non-default** admin auth values (the server fails fast in production if these are left at defaults):
	- `OGP_ADMIN_USERNAME`
	- `OGP_ADMIN_PASSWORD`
	- `OGP_ADMIN_AUTH_SECRET`
- Keep `OGP_ADMIN_AUTH_ENABLED=true` (recommended) so admin APIs stay cookie-protected.
- If you run multiple gateway replicas, note that customer tx rate limiting and idempotency caching are **per-process** (in-memory). For multi-replica deployments, move these controls to an API gateway/Redis or accept best-effort semantics.

### Production env template (example)

Platform-admin server (example `.env`):

```bash
# runtime
NODE_ENV=production
PORT=8080

# admin auth (REQUIRED in production)
OGP_ADMIN_USERNAME=admin
OGP_ADMIN_PASSWORD=change-me
OGP_ADMIN_AUTH_SECRET=change-me-to-a-long-random-string

# persistence (recommended)
OGP_ADMIN_STORE=postgres
DATABASE_URL=postgres://USER:PASSWORD@HOST:5432/ogp_admin

# upstreams (required for customer gateway)
OGP_TOKEN_AUTHORITY_URL=http://token-authority:8080
OGP_CONTRACTS_URL=http://contracts:8080

# optional
# OGP_DOMAIN_REGISTRY_URL=http://domain-registry:8080

# optional tuning
# OGP_CUSTOMER_TX_MAX_REQ_PER_MIN=120
# OGP_CUSTOMER_TX_IDEMPOTENCY_TTL_MS=300000
```

Customer client (example `.env` for your backend integrating with OGP):

```bash
OGP_BASE_URL=https://<your-platform-admin-host>
OGP_CUSTOMER_TOKEN=<bearer-token-from-platform-admin>
```

### Persistence (Postgres)

By default the server uses a local file store (`server/data/state.json`).

To use a dedicated Postgres database (recommended for shared use across OGP packages), set:

- `OGP_ADMIN_STORE=postgres`
- `DATABASE_URL=postgres://USER:PASSWORD@HOST:5432/DBNAME`

For local Postgres you can use the provided compose file:

```bash
docker compose up -d
export OGP_ADMIN_STORE=postgres
export DATABASE_URL=postgres://ogp_admin:ogp_admin_pw@localhost:5432/ogp_admin
npm run dev
```

Notes:
- The server auto-creates a dedicated schema of tables (e.g. `ogp_platform_admin_customers`, `ogp_platform_admin_domains`, `ogp_platform_admin_domain_proposals`, etc.) and seeds from `server/data/state.json` on first run.
- If you previously ran an older build that used the legacy table `ogp_platform_admin_state`, the server will migrate that row into the new tables automatically.
- DB connections are plain (no SSL/TLS) by design for this setup.

For production-style serving (UI from the API server), run:

```bash
npm run build
npm start
```

- UI: http://localhost:8080

## Docker

```bash
docker build -t ogp-platform-admin:local .
docker run --rm -p 8080:8080 \
	-e PORT=8080 \
	-e OGP_ADMIN_STORE=postgres \
	-e DATABASE_URL=postgres://USER:PASSWORD@HOST:5432/DBNAME \
	ogp-platform-admin:local
```

## Notes

- `ogp-platform-admin/server` intentionally does not ship with an `npm test` script; running `npm test` from that folder will exit non-zero.
