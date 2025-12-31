import React, { useEffect, useState } from "react";
import { api } from "../api.js";

function csvEscape(v) {
  if (v == null) return "";
  const s = typeof v === "string" ? v : JSON.stringify(v);
  const needs = /[",\n\r]/.test(s);
  const escaped = s.replace(/"/g, '""');
  return needs ? `"${escaped}"` : escaped;
}

function rowsToCsv(columns, rows) {
  const cols = Array.isArray(columns) ? columns : [];
  const rs = Array.isArray(rows) ? rows : [];
  const header = cols.map(csvEscape).join(",");
  const lines = rs.map((r) => cols.map((c) => csvEscape(r?.[c])).join(","));
  return [header, ...lines].join("\n");
}

export default function DbDataPage() {
  const [db, setDb] = useState(null);
  const [catalog, setCatalog] = useState(null);
  const [err, setErr] = useState("");

  const [sql, setSql] = useState("SELECT * FROM ogp_platform_admin_domains");
  const [queryResult, setQueryResult] = useState(null);
  const [csvUrl, setCsvUrl] = useState("");

  async function refresh() {
    try {
      setErr("");
      setCsvUrl("");
      setDb(await api.getDb());
      setCatalog(await api.getDbCatalog());
    } catch (e) {
      setErr(e.message);
    }
  }

  async function runQuery() {
    try {
      setErr("");
      setQueryResult(null);
      setCsvUrl("");
      const r = await api.runDbQuery(sql);
      setQueryResult(r);

      const csv = rowsToCsv(r.columns, r.rows);
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      setCsvUrl(url);
    } catch (e) {
      setErr(e.message);
    }
  }

  useEffect(() => {
    refresh();
  }, []);

  return (
    <div>
      <h2>DB Data</h2>
      {err ? <div style={{ color: "crimson" }}>{err}</div> : null}
      <button onClick={refresh} style={{ marginBottom: 12 }}>Refresh</button>

      <h3>Available DB</h3>
      {catalog ? (
        <div style={{ border: "1px solid #eee", borderRadius: 8, padding: 12, marginBottom: 12 }}>
          <div><b>Store mode:</b> {catalog.storeMode}</div>
          <div><b>Admin Postgres enabled:</b> {catalog.enabled ? "yes" : "no"}</div>
          <div><b>Current database:</b> {catalog.currentDatabase || "-"}</div>

          {catalog.enabled ? (
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginTop: 10 }}>
              <div>
                <div style={{ fontWeight: 600, marginBottom: 6 }}>Databases</div>
                <div style={{ maxHeight: 220, overflow: "auto", border: "1px solid #f0f0f0", borderRadius: 6, padding: 8 }}>
                  {(catalog.databases || []).length ? (
                    <ul style={{ margin: 0, paddingLeft: 18 }}>
                      {(catalog.databases || []).map((d) => (
                        <li key={d.name}>{d.name}</li>
                      ))}
                    </ul>
                  ) : (
                    <div>No databases found.</div>
                  )}
                </div>
              </div>
              <div>
                <div style={{ fontWeight: 600, marginBottom: 6 }}>Tables</div>
                <div style={{ maxHeight: 220, overflow: "auto", border: "1px solid #f0f0f0", borderRadius: 6, padding: 8 }}>
                  {(catalog.tables || []).length ? (
                    <ul style={{ margin: 0, paddingLeft: 18 }}>
                      {(catalog.tables || []).map((t) => (
                        <li key={`${t.schema}.${t.name}`}>{t.schema}.{t.name}</li>
                      ))}
                    </ul>
                  ) : (
                    <div>No tables found.</div>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div style={{ marginTop: 10, color: "#555" }}>
              Custom queries are available only when Admin store mode is <b>postgres</b> (set <b>DATABASE_URL</b> or <b>OGP_ADMIN_DATABASE_URL</b>).
            </div>
          )}
        </div>
      ) : (
        <div style={{ marginBottom: 12 }}>Loading DB catalog…</div>
      )}

      <h3>Custom query (read-only)</h3>
      <div style={{ border: "1px solid #eee", borderRadius: 8, padding: 12, marginBottom: 12 }}>
        <div style={{ marginBottom: 8, color: "#555" }}>
          Only <b>SELECT</b> queries are allowed. Results are capped to 5000 rows.
        </div>
        <textarea
          value={sql}
          onChange={(e) => setSql(e.target.value)}
          rows={6}
          style={{ width: "100%", marginBottom: 8 }}
          placeholder="SELECT * FROM ..."
        />
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <button onClick={runQuery} disabled={!catalog?.enabled || !String(sql || "").trim()}>
            Run query
          </button>
          {csvUrl ? (
            <a href={csvUrl} download="query.csv">Export CSV</a>
          ) : null}
        </div>

        {queryResult ? (
          <div style={{ marginTop: 10 }}>
            <div style={{ marginBottom: 6 }}>
              Rows: <b>{queryResult.rowCount ?? (queryResult.rows || []).length}</b> | Columns: <b>{(queryResult.columns || []).length}</b>
            </div>
            {(queryResult.rows || []).length ? (
              <div style={{ maxHeight: 320, overflow: "auto", border: "1px solid #f0f0f0", borderRadius: 6 }}>
                <table width="100%" cellPadding="6" style={{ borderCollapse: "collapse" }}>
                  <thead>
                    <tr>
                      {(queryResult.columns || []).map((c) => (
                        <th key={c} align="left" style={{ borderBottom: "1px solid #eee" }}>{c}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {(queryResult.rows || []).slice(0, 50).map((r, idx) => (
                      <tr key={idx} style={{ borderTop: "1px solid #f7f7f7" }}>
                        {(queryResult.columns || []).map((c) => (
                          <td key={c}>{r?.[c] == null ? "" : String(r[c])}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div>No rows returned.</div>
            )}
          </div>
        ) : null}
      </div>

      <h3>Raw admin state</h3>
      <pre style={{ whiteSpace: "pre-wrap", border: "1px solid #eee", borderRadius: 8, padding: 12, maxHeight: 520, overflow: "auto" }}>
        {db ? JSON.stringify(db, null, 2) : "Loading..."}
      </pre>
    </div>
  );
}
