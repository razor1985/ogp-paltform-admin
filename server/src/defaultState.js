export const defaultState = {
  nodes: [],
  services: [],
  customers: [],
  licenses: [],
  customerLicenses: [],
  domainProposals: [],
  domainReleases: [],
  domains: [],
  settings: {
    logs: {
      retentionDays: 30,
      maxEntries: 200000,
      captureCustomerTraffic: true
    }
  },
  keys: {
    activeKeyId: "key-1",
    keys: [{ id: "key-1", status: "active", createdAt: "2025-01-01T00:00:00.000Z" }]
  },
  logs: [{ ts: "2025-01-01T00:00:00.000Z", level: "info", msg: "platform-admin initialized" }],
  billing: { currency: "USD", usage: [], invoices: [] }
};
