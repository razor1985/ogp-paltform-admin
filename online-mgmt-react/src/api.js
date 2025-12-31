async function request(path, options) {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...options
  });

  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const message = body?.error || `HTTP ${res.status}`;
    throw new Error(message);
  }
  if (!body?.ok) throw new Error(body?.error || "Request failed");
  return body.data;
}

export const api = {
  listNodes: () => request("/api/nodes"),
  addNode: (payload) => request("/api/nodes", { method: "POST", body: JSON.stringify(payload) }),
  deleteNode: (id) => request(`/api/nodes/${id}`, { method: "DELETE" }),

  listServices: () => request("/api/services"),
  addService: (payload) => request("/api/services", { method: "POST", body: JSON.stringify(payload) }),
  deleteService: (id) => request(`/api/services/${id}`, { method: "DELETE" }),

  listCustomers: () => request("/api/customers"),
  addCustomer: (payload) => request("/api/customers", { method: "POST", body: JSON.stringify(payload) }),
  suspendCustomer: (id) => request(`/api/customers/${id}/suspend`, { method: "POST" }),
  offboardCustomer: (id) => request(`/api/customers/${id}/offboard`, { method: "POST" }),

  listDomains: () => request("/api/domains"),
  addDomain: (payload) => request("/api/domains", { method: "POST", body: JSON.stringify(payload) }),
  deleteDomain: (id) => request(`/api/domains/${id}`, { method: "DELETE" }),

  getKeys: () => request("/api/keys"),
  rotateKeys: () => request("/api/keys/rotate", { method: "POST" }),

  getLogs: (limit = 200) => request(`/api/logs?limit=${limit}`),
  getHealth: () => request("/api/metrics/health"),
  getBilling: () => request("/api/metrics/billing"),
  getDb: () => request("/api/db")
};
