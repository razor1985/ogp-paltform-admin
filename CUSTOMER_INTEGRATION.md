# OGP Customer Integration (Recommended Pattern)

This guide describes how a **customer** uses OGP after an admin assigns them a license.

Recommended integration: **Backend-to-Platform**.
- Your **backend** (API server) calls OGP services.
- Your **frontend/mobile** never talks to OGP directly with long-lived credentials.

## What you receive from the OGP admin

You need these two items to start:

1) **Deployment bundle** (Docker Compose or Kubernetes)
- Contains the service endpoints, wiring, and trust material references for your tenant.
- This bundle is the source of truth for which URLs to call.

2) **Customer access token**
- A bearer token minted by the admin (license-gated).
- Used to authenticate your calls to customer-facing OGP APIs.

## Step 1 — Deploy the bundle in your environment

### Option A: Docker Compose
- Unpack the export bundle.
- Run the provided compose file:

```bash
docker compose up -d
```

### Option B: Kubernetes
- Apply the provided manifests (or your platform’s equivalent):

```bash
kubectl apply -f .
```

After deploy, identify your **OGP base URL(s)** from the bundle output/configuration. Keep them handy.

## Step 2 — Store configuration securely

In your backend, store these values in a secret manager (recommended) or environment variables:

- `OGP_BASE_URL` — the base URL you will call (from the bundle)
- `OGP_CUSTOMER_TOKEN` — the bearer token (treat like a password)

Do NOT:
- hardcode tokens into source code
- ship the token to the browser/mobile app

Recommended (secure defaults):
- Store `OGP_CUSTOMER_TOKEN` in a secret manager (Vault / AWS Secrets Manager / GCP Secret Manager / Kubernetes Secret with encryption at rest).
- Restrict who/what can read the secret (least privilege; separate per environment).
- Do not log tokens, even in debug logs.

## Network + transport security (required in production)

- Prefer private networking so OGP endpoints are not Internet-exposed (VPC/VNet peering, private load balancers, internal DNS).
- If endpoints must be reachable over the Internet, put them behind TLS termination + WAF/rate limiting and apply IP allowlisting.
- Use HTTPS/TLS from your backend to OGP. If your bundle/topology supports mTLS, enable mTLS for backend → OGP.

Operational guardrails:
- Apply timeouts on all calls (avoid hanging requests).
- Use retries with exponential backoff only for safe/idempotent operations.

## Traffic constraints and abuse prevention (required)

To protect platform stability and prevent accidental flooding (or intentional abuse), implement these constraints in your integration.

Client behavior requirements:
- Do not run tight polling loops. Prefer event-driven flows where possible.
- Enforce a maximum request rate from your backend to OGP (rate limit per service/route).
- Enforce a maximum in-flight concurrency (cap parallel requests).
- Always apply timeouts; do not keep retrying indefinitely.
- If you receive `429 Too Many Requests` or `503`, back off and retry with exponential backoff + jitter.
- Retries must be limited (recommended: 3–5 attempts) and only for safe/idempotent operations.
- If an operation is not naturally idempotent, use an idempotency key (if supported) or ensure your business layer deduplicates requests.

Recommended starting limits (adjust based on admin guidance and real load):
- Concurrency cap: 5–20 in-flight requests per backend instance
- Sustained rate cap: 10–50 requests/second per backend instance
- Burst cap: short bursts allowed, but enforce token-bucket style limiting

Operational protection (strongly recommended):
- Put an API gateway/WAF in front of outbound calls from your backend to OGP.
- Add circuit breakers: if OGP is degraded, fail fast and shed load.
- Monitor and alert on spikes (request rate, error rate, latency).

Enforcement note:
- Excessive traffic or abusive patterns may lead to throttling, temporary blocking, token revocation, or customer suspension.

## Step 3 — Integrate from your backend (example)

### Minimal HTTP wrapper (Node.js)

```js
// ogpClient.js
export async function ogpFetch(path, { method = "GET", body } = {}) {
  const baseUrl = process.env.OGP_BASE_URL;
  const token = process.env.OGP_CUSTOMER_TOKEN;

  if (!baseUrl) throw new Error("Missing OGP_BASE_URL");
  if (!token) throw new Error("Missing OGP_CUSTOMER_TOKEN");

  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${token}`
    },
    body: body ? JSON.stringify(body) : undefined
  });

  if (res.status === 401) {
    throw new Error("OGP unauthorized (token missing/expired/invalid)");
  }
  if (res.status === 403) {
    throw new Error("OGP forbidden (token valid but not entitled by scope/license)");
  }
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`OGP error ${res.status}: ${text}`);
  }

  const text = await res.text();
  return text ? JSON.parse(text) : null;
}
```

### Use it in your API route

```js
import express from "express";
import { ogpFetch } from "./ogpClient.js";

const app = express();
app.use(express.json());

// Example: your app endpoint
app.post("/api/my-business-action", async (req, res) => {
  // Map your business payload to the appropriate OGP call.
  // The exact OGP path depends on which services are included in your deployment bundle.
  const result = await ogpFetch("/SOME_OGP_PATH", { method: "POST", body: req.body });
  res.json({ ok: true, data: result });
});

app.listen(3000);
```

## What to call first

Because the exact customer-facing OGP endpoints depend on your bundle/topology, start with a simple verification call:

- Call the bundle’s “health” or “token verify/introspect” endpoint (if present)
- Confirm you get a successful response using `Authorization: Bearer <token>`

If you’re not sure which endpoint to hit first, ask the OGP admin for the recommended “first call” URL for your deployment.

## Environment template (copy/paste)

Customer backend service (example `.env`):

```bash
# Base URL of the platform-admin deployment you were onboarded to
OGP_BASE_URL=https://<your-platform-admin-host>

# Customer bearer token minted by the platform admin (treat like a password)
OGP_CUSTOMER_TOKEN=<bearer-token>
```

## Customer gateway APIs (platform-admin)

Most production deployments expose a single **customer gateway** (platform-admin) that fronts internal services and enforces:

- Token Authority verification
- License/domain entitlements
- Rate limiting + optional idempotency (for tx submit)
- Customer-safe audit logging

### Scopes

Your customer access token will include a subset of these scopes (license-gated):

- `platform:metrics_read` — read customer metrics proxies
- `platform:logs_read` — read customer log/alert proxies
- `platform:tx_read` — read customer-facing contracts/tx metadata and ledger proxy routes
- `platform:tx_audit_read` — read your own tx execution audit log (recommended)
- `platform:tx_submit` — submit/execute contracts

### Common endpoints

All endpoints require `Authorization: Bearer <OGP_CUSTOMER_TOKEN>`.

Contract discovery:

- `GET /api/customer/domains`
  - Returns the domain manifests your tenant is allowed to use.
- `GET /api/customer/contracts/catalog?domains=agriculture,healthcare`
  - Returns contracts catalog filtered to domains you’re entitled to.
- `GET /api/customer/contracts/registry`
  - Returns the contract registry view (optionally including schemas).

Tx execution:

- `POST /api/customer/tx/execute` (requires `platform:tx_submit`)
  - Forwards to the Contracts service execute endpoint.
  - Supports idempotency with header `Idempotency-Key` (or `x-ogp-idempotency-key`).

Example:

```bash
curl -sS -X POST "$OGP_BASE_URL/api/customer/tx/execute" \
  -H "Authorization: Bearer $OGP_CUSTOMER_TOKEN" \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: order-1234-step-1' \
  -d '{
    "contractId": "agriculture.<orgId>.livestockAuction",
    "txData": {
      "action": "auction.create",
      "auctionId": "auc-001",
      "lotId": "lot-001"
    },
    "version": "v1"
  }'
```

Receipt / evidence:

- Successful executions return a receipt object when supported by the Contracts service:
  - `result.__receipt.blockId`
  - `result.__receipt.contractId`
  - `result.__receipt.contractVersion`
  - `result.__receipt.contractHash`

You can store this receipt alongside your business record as durable evidence of what was committed.

Tx audit log (customer-pullable):

- `GET /api/customer/tx/audit` (prefers `platform:tx_audit_read`, also allows `platform:tx_read`)
  - Returns only audit entries where `actor.type=customer` and `actor.id=<your customer id>`.
  - Supports filtering:
    - `?since=<iso>`
    - `?limit=<n>`
    - `?contractId=<contractId>`

Example:

```bash
curl -sS "$OGP_BASE_URL/api/customer/tx/audit?since=2024-01-01T00:00:00.000Z&limit=200" \
  -H "Authorization: Bearer $OGP_CUSTOMER_TOKEN"
```

Ledger read-only proxy:

- `GET /api/customer/ledger/*` (requires `platform:tx_read`)
  - Allows customer-safe access to specific ledger endpoints (allowlisted by the platform admin).

Metrics/logs proxies (deployment-dependent):

- `GET /api/customer/metrics/*` (requires `platform:metrics_read`)
- `GET /api/customer/logs/*` (requires `platform:logs_read`)

### Billing metrics

In many deployments, billing is exposed as an **admin** metric endpoint:

- `GET /api/metrics/billing`

Whether a customer can call this directly depends on your deployment’s admin-auth configuration.

Recommended production pattern:

- If customers must self-serve billing: expose a dedicated customer-billing endpoint (customer token protected) that returns only their billing data.
- If billing is back-office only: keep `/api/metrics/billing` admin-only and export customer billing via invoices/portal URLs.

## Token lifecycle and operational behavior

- **Rotation** (recommended): rotate tokens on a schedule (e.g., monthly) and immediately upon suspected exposure.
  - Request a new token from the admin.
  - Update your secret store.
  - Redeploy/restart your backend so it picks up the new secret.
- **Revocation/suspension**: if your customer is suspended/offboarded or token is revoked, OGP calls will begin failing immediately with `401/403`.
- **Error handling**:
  - `401` → token invalid/expired/missing
  - `403` → token valid but not permitted (scope/license)
  - `5xx` → service down/misconfigured/upstream issue

## Logging and privacy (recommended)

- Log request IDs, status codes, latency, and error codes.
- Do not log `Authorization` headers or full tokens.
- If you log payloads for debugging, scrub PII/secrets and disable payload logging in production.

## Security checklist (recommended)

- Keep `OGP_CUSTOMER_TOKEN` only on backend servers.
- Use a secret manager (not `.env` in production).
- Log request IDs and status codes; avoid logging full tokens.
- Apply network policies so only your backend can reach OGP endpoints.
- Prefer private networking + TLS (and mTLS if available).

---

### Admin-side mapping (for reference)

- Admin assigns license → customer becomes eligible for access.
- Admin mints customer access token → customer backend can authenticate.
- Admin exports deployment bundle → customer can deploy + discover correct base URLs.
