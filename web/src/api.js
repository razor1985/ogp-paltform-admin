async function request(path, options) {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    ...options
  });
  let body;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (!res.ok) {
    const msg = body?.error || body?.message || `Request failed (${res.status})`;
    throw new Error(msg);
  }
  if (!body?.ok) throw new Error(body?.error || "Request failed");
  return body.data;
}

export const api = {
  // auth
  authMe: () => request("/api/auth/me"),
  login: (payload) => request("/api/auth/login", { method: "POST", body: JSON.stringify(payload) }),
  logout: () => request("/api/auth/logout", { method: "POST" }),

  // nodes
  listNodes: () => request("/api/nodes"),
  addNode: (payload) => request("/api/nodes", { method: "POST", body: JSON.stringify(payload) }),
  updateNode: (id, payload) => request(`/api/nodes/${id}`, { method: "PATCH", body: JSON.stringify(payload) }),
  deleteNode: (id) => request(`/api/nodes/${id}`, { method: "DELETE" }),

  // services
  listServices: () => request("/api/services"),
  addService: (payload) => request("/api/services", { method: "POST", body: JSON.stringify(payload) }),
  updateService: (id, payload) => request(`/api/services/${id}`, { method: "PATCH", body: JSON.stringify(payload) }),
  deleteService: (id) => request(`/api/services/${id}`, { method: "DELETE" }),

  // customers
  listCustomers: () => request("/api/customers"),
  addCustomer: (payload) => request("/api/customers", { method: "POST", body: JSON.stringify(payload) }),
  updateCustomer: (id, payload) => request(`/api/customers/${id}`, { method: "PATCH", body: JSON.stringify(payload) }),
  suspendCustomer: (id) => request(`/api/customers/${id}/suspend`, { method: "POST" }),
  offboardCustomer: (id) => request(`/api/customers/${id}/offboard`, { method: "POST" }),

  // domains
  listDomains: () => request("/api/domains"),
  addDomain: (payload) => request("/api/domains", { method: "POST", body: JSON.stringify(payload) }),
  updateDomain: (id, payload) => request(`/api/domains/${id}`, { method: "PATCH", body: JSON.stringify(payload) }),
  deleteDomain: (id) => request(`/api/domains/${id}`, { method: "DELETE" }),

  // keys
  getKeys: () => request("/api/keys"),
  rotateKeys: () => request("/api/keys/rotate", { method: "POST" }),

  // logs
  getLogs: ({ limit = 200, sources, levels, categories, since } = {}) => {
    const qs = new URLSearchParams();
    qs.set("limit", String(limit));
    if (sources) qs.set("sources", Array.isArray(sources) ? sources.join(",") : String(sources));
    if (levels) qs.set("levels", Array.isArray(levels) ? levels.join(",") : String(levels));
    if (categories) qs.set("categories", Array.isArray(categories) ? categories.join(",") : String(categories));
    if (since) qs.set("since", String(since));
    return request(`/api/logs?${qs.toString()}`);
  },
  getLogSettings: () => request("/api/settings/logs"),
  updateLogSettings: (payload) => request("/api/settings/logs", { method: "PUT", body: JSON.stringify(payload || {}) }),
  ingestLogs: (payload) => request("/api/logs/ingest", { method: "POST", body: JSON.stringify(payload || {}) }),

  // metrics
  getHealthMetrics: () => request("/api/metrics/health"),
  getBillingMetrics: () => request("/api/metrics/billing"),

  // db
  getDb: () => request("/api/db"),
  getDbCatalog: () => request("/api/db/catalog"),
  runDbQuery: (sql) => request("/api/db/query", { method: "POST", body: JSON.stringify({ sql }) }),

  // domain approvals (Model A)
  listDomainProposals: () => request("/api/domain-proposals"),
  submitDomainProposal: (payload) => request("/api/domain-proposals", { method: "POST", body: JSON.stringify(payload) }),
  approveDomainProposal: (id, payload) => request(`/api/domain-proposals/${id}/approve`, { method: "POST", body: JSON.stringify(payload || {}) }),
  rejectDomainProposal: (id, payload) => request(`/api/domain-proposals/${id}/reject`, { method: "POST", body: JSON.stringify(payload || {}) }),
  listDomainReleases: () => request("/api/domain-releases"),
  activateDomainRelease: (id) => request(`/api/domain-releases/${id}/activate`, { method: "POST" })
  ,

  // upstreams
  listUpstreams: () => request("/api/upstreams"),

  // licenses
  listLicenses: () => request("/api/licenses"),
  addLicense: (payload) => request("/api/licenses", { method: "POST", body: JSON.stringify(payload) }),
  updateLicense: (id, payload) => request(`/api/licenses/${id}`, { method: "PATCH", body: JSON.stringify(payload) }),
  deleteLicense: (id) => request(`/api/licenses/${id}`, { method: "DELETE" }),

  listCustomerLicenses: (customerId) => request(customerId ? `/api/customer-licenses?customerId=${encodeURIComponent(customerId)}` : "/api/customer-licenses"),
  assignCustomerLicense: (payload) => request("/api/customer-licenses", { method: "POST", body: JSON.stringify(payload) }),
  updateCustomerLicense: (id, payload) => request(`/api/customer-licenses/${id}`, { method: "PATCH", body: JSON.stringify(payload) }),
  deleteCustomerLicense: (id) => request(`/api/customer-licenses/${id}`, { method: "DELETE" }),

  // customer access tokens (license-gated)
  mintCustomerAccessToken: (payload) => request("/api/customer-access/token", { method: "POST", body: JSON.stringify(payload) }),
  verifyCustomerAccessToken: (token) => request("/api/customer-access/verify", { method: "POST", body: JSON.stringify({ token }) }),
  listCustomerAccessTokenAudit: (customerId, limit = 200) => request(`/api/customer-access/audit?customerId=${encodeURIComponent(customerId || "")}&limit=${encodeURIComponent(limit)}`),

  // deployment export
  getCustomerDeploymentBundle: (customerId, format = "docker-compose") =>
    request(`/api/customers/${encodeURIComponent(customerId)}/deployment?format=${encodeURIComponent(format)}`),

  // token authority (proxied via admin server)
  taConfig: () => request("/api/token-authority/config"),
  taHealth: () => request("/api/token-authority/health"),
  taGetActiveServiceKey: (serviceName) => request(`/api/token-authority/service-keys/active?serviceName=${encodeURIComponent(serviceName || "")}`),
  taListServiceKeys: (serviceName) => request(`/api/token-authority/service-keys?serviceName=${encodeURIComponent(serviceName || "")}`),
  taVerifyServiceKey: (payload) => request("/api/token-authority/verify/service-key", { method: "POST", body: JSON.stringify(payload) }),
  taMintServiceToken: (payload) => request("/api/token-authority/token/service/mint", { method: "POST", body: JSON.stringify(payload) }),
  taIssueToken: (payload) => request("/api/token-authority/token/issue", { method: "POST", body: JSON.stringify(payload) }),
  taVerifyToken: (payload) => request("/api/token-authority/token/verify", { method: "POST", body: JSON.stringify(payload) }),
  taRevokeToken: (payload) => request("/api/token-authority/token/revoke", { method: "POST", body: JSON.stringify(payload) }),
  taTokenMetadata: (token) => request(`/api/token-authority/token/metadata?token=${encodeURIComponent(token || "")}`),
  taIntrospectScope: (payload) => request("/api/token-authority/introspect/scope", { method: "POST", body: JSON.stringify(payload) }),
  taBroadcastDomain: (payload) => request("/api/token-authority/domains/broadcast", { method: "POST", body: JSON.stringify(payload) })
};
