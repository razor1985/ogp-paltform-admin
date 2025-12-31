import React, { useEffect, useState } from "react";
import { api } from "../api.js";

function toNumberOrNull(v) {
  if (v == null || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const n = Number(String(v).replace(/,/g, "").trim());
  return Number.isFinite(n) ? n : null;
}

function asIsoOrNull(v) {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function pickAmount(invoice) {
  const i = invoice && typeof invoice === "object" ? invoice : {};
  // Common amount field names.
  const candidates = [
    i.amountDue,
    i.amount_due,
    i.amount,
    i.total,
    i.totalAmount,
    i.total_amount,
    i.subtotal,
    i.sub_total
  ];
  for (const c of candidates) {
    const n = toNumberOrNull(c);
    if (n != null) return n;
  }
  return 0;
}

function pickStatus(invoice) {
  const i = invoice && typeof invoice === "object" ? invoice : {};
  const raw = String(i.status || i.state || i.paymentStatus || i.payment_status || "").toLowerCase().trim();
  if (!raw) return "unknown";
  if (["paid", "settled", "complete", "completed"].includes(raw)) return "paid";
  if (["open", "unpaid", "pending", "due"].includes(raw)) return "open";
  if (["overdue", "past_due", "past-due"].includes(raw)) return "overdue";
  if (["void", "voided", "canceled", "cancelled"].includes(raw)) return "void";
  return raw;
}

function pickDueDate(invoice) {
  const i = invoice && typeof invoice === "object" ? invoice : {};
  return asIsoOrNull(i.dueDate || i.due_date || i.dueAt || i.due_at);
}

function pickIssuedAt(invoice) {
  const i = invoice && typeof invoice === "object" ? invoice : {};
  return asIsoOrNull(i.issuedAt || i.issued_at || i.createdAt || i.created_at || i.date);
}

function pickPaidAt(invoice) {
  const i = invoice && typeof invoice === "object" ? invoice : {};
  return asIsoOrNull(i.paidAt || i.paid_at || i.settledAt || i.settled_at);
}

function formatMoney(currency, amount) {
  const n = toNumberOrNull(amount) ?? 0;
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency: currency || "USD" }).format(n);
  } catch {
    return `${currency || "USD"} ${n.toFixed(2)}`;
  }
}

function formatPercent(v) {
  const n = toNumberOrNull(v);
  if (n == null) return "-";
  // Supports both 0.12 and 12 inputs.
  const pct = n <= 1 ? n * 100 : n;
  return `${pct.toFixed(2)}%`;
}

function formatNumber(v, { maximumFractionDigits = 2 } = {}) {
  const n = toNumberOrNull(v);
  if (n == null) return "-";
  try {
    return new Intl.NumberFormat(undefined, { maximumFractionDigits }).format(n);
  } catch {
    return String(n);
  }
}

function flattenNumeric(obj, prefix = "", out = {}) {
  if (!obj || typeof obj !== "object") return out;
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      flattenNumeric(v, key, out);
      continue;
    }
    const n = toNumberOrNull(v);
    if (n != null) out[key] = (out[key] || 0) + n;
  }
  return out;
}

export default function BillingPage() {
  const [billing, setBilling] = useState(null);
  const [err, setErr] = useState("");

  async function refresh() {
    try {
      setErr("");
      setBilling(await api.getBillingMetrics());
    } catch (e) {
      setErr(e.message);
    }
  }

  useEffect(() => { refresh(); }, []);

  const currency = billing?.currency || "USD";
  const invoices = Array.isArray(billing?.invoices) ? billing.invoices : [];

  // Backward compatible: old shape used `usage: []`.
  // Prod shape uses `usage_records: []`.
  const usageRecords = Array.isArray(billing?.usage_records)
    ? billing.usage_records
    : Array.isArray(billing?.usage)
      ? billing.usage
      : [];

  const invoiceSummary = billing?.invoice_summary && typeof billing.invoice_summary === "object" ? billing.invoice_summary : null;
  const usageSummary = billing?.usage_summary && typeof billing.usage_summary === "object" ? billing.usage_summary : null;

  const nowMs = Date.now();

  const invoiceRows = invoices
    .map((inv) => {
      const amount = pickAmount(inv);
      const status = pickStatus(inv);
      const due = pickDueDate(inv);
      const issuedAt = pickIssuedAt(inv);
      const paidAt = pickPaidAt(inv);
      const dueMs = due ? new Date(due).getTime() : null;
      const isPaid = status === "paid" || !!paidAt;
      const isOverdue = !isPaid && dueMs != null && dueMs < nowMs;
      return {
        raw: inv,
        amount,
        status: isOverdue ? "overdue" : status,
        due,
        issuedAt,
        paidAt
      };
    })
    .sort((a, b) => String(b.issuedAt || "").localeCompare(String(a.issuedAt || "")));

  const invoiceCountsByStatus = invoiceRows.reduce((acc, r) => {
    acc[r.status] = (acc[r.status] || 0) + 1;
    return acc;
  }, {});

  const totals = invoiceRows.reduce(
    (acc, r) => {
      const amt = toNumberOrNull(r.amount) ?? 0;
      acc.totalInvoiced += amt;
      if (r.status === "paid") acc.totalPaid += amt;
      if (r.status !== "paid" && r.status !== "void") acc.totalOutstanding += amt;
      if (r.status === "overdue") acc.totalOverdue += amt;
      return acc;
    },
    { totalInvoiced: 0, totalPaid: 0, totalOutstanding: 0, totalOverdue: 0 }
  );

  const lastIssuedAt = invoiceRows.map((r) => r.issuedAt).filter(Boolean).sort().slice(-1)[0] || null;
  const lastPaidAt = invoiceRows.map((r) => r.paidAt).filter(Boolean).sort().slice(-1)[0] || null;

  const nextDue = invoiceRows
    .filter((r) => r.status !== "paid" && r.status !== "void" && r.due)
    .map((r) => r.due)
    .sort()[0] || null;

  const usageNumericTotals = usageRecords.reduce((acc, u) => {
    if (!u || typeof u !== "object") return acc;
    // Prefer typical nesting if present.
    const base = u.metrics && typeof u.metrics === "object" ? u.metrics : u;
    return flattenNumeric(base, "", acc);
  }, {});

  const usageKeys = Object.keys(usageNumericTotals).sort();

  // Schema-aware usage aggregation for prod shape.
  const usageSummaryMetrics = usageSummary?.metrics && typeof usageSummary.metrics === "object" ? usageSummary.metrics : null;
  const usageMetricRows = usageSummaryMetrics
    ? Object.entries(usageSummaryMetrics)
        .map(([metricId, m]) => ({
          metricId,
          total: m?.total,
          customers: m?.customers,
          amount: m?.amount,
          averagePerCustomer: m?.average_per_customer ?? m?.averagePerCustomer,
          p95PerCustomer: m?.p95_per_customer ?? m?.p95PerCustomer,
          momGrowth: m?.growth_month_over_month ?? m?.growthMonthOverMonth
        }))
        .sort((a, b) => (toNumberOrNull(b.amount) ?? 0) - (toNumberOrNull(a.amount) ?? 0))
    : [];

  const topMetersByCost = usageMetricRows.slice(0, 10);

  const invoiceCustomerTotals = Array.isArray(invoiceSummary?.customer_totals) ? invoiceSummary.customer_totals : [];
  const topCustomersByRevenue = invoiceCustomerTotals
    .map((c) => ({
      customerId: c.customer_id || c.customerId || "",
      customerName: c.customer_name || c.customerName || "",
      plan: c.plan || "",
      status: c.status || "",
      totalInvoiced: toNumberOrNull(c.total_invoiced ?? c.totalInvoiced) ?? 0,
      totalPaid: toNumberOrNull(c.total_paid ?? c.totalPaid) ?? 0,
      balance: toNumberOrNull(c.balance) ?? 0,
      mrr: toNumberOrNull(c.mrr) ?? 0
    }))
    .sort((a, b) => b.totalInvoiced - a.totalInvoiced)
    .slice(0, 10);

  // Fallbacks when summaries are missing.
  const fallbackTopCustomersFromInvoices = invoiceSummary
    ? []
    : invoiceRows
        .reduce((acc, r) => {
          const cid = String(r?.raw?.customer?.id || r?.raw?.customer_id || r?.raw?.customerId || "unknown");
          const name = String(r?.raw?.customer?.name || r?.raw?.customer_name || "");
          const cur = acc.get(cid) || { customerId: cid, customerName: name, totalInvoiced: 0 };
          cur.totalInvoiced += toNumberOrNull(r.amount) ?? 0;
          if (!cur.customerName && name) cur.customerName = name;
          acc.set(cid, cur);
          return acc;
        }, new Map())
        .values();

  const fallbackTopCustomersList = Array.from(fallbackTopCustomersFromInvoices || [])
    .sort((a, b) => (b.totalInvoiced || 0) - (a.totalInvoiced || 0))
    .slice(0, 10);

  const fallbackTopMetersFromUsageRecords = usageMetricRows.length
    ? []
    : Array.from(
        usageRecords.reduce((acc, u) => {
          const meterId = String(u?.meter_id || u?.meterId || u?.metric_id || u?.metricId || u?.meter_name || "unknown");
          const cur = acc.get(meterId) || { meterId, amount: 0, total: 0, customers: new Set() };
          cur.amount += toNumberOrNull(u?.amount) ?? 0;
          cur.total += toNumberOrNull(u?.quantity) ?? 0;
          const cust = u?.customer_id || u?.customerId;
          if (cust) cur.customers.add(String(cust));
          acc.set(meterId, cur);
          return acc;
        }, new Map())
      )
        .map((x) => ({
          metricId: x.meterId,
          amount: x.amount,
          total: x.total,
          customers: x.customers.size
        }))
        .sort((a, b) => (toNumberOrNull(b.amount) ?? 0) - (toNumberOrNull(a.amount) ?? 0))
        .slice(0, 10);

  const byTier = Array.isArray(usageSummary?.by_customer_tier) ? usageSummary.by_customer_tier : [];

  const recurring = billing?.is_recurring;
  const billingFrequency = billing?.billing_frequency;
  const nextBillingDate = asIsoOrNull(billing?.next_billing_date);
  const trialEndDate = asIsoOrNull(billing?.trial_end_date);

  const baseCurrency = billing?.base_currency || null;
  const customerCurrency = billing?.customer_currency || null;
  const exchangeRate = toNumberOrNull(billing?.exchange_rate);
  const conversionFee = toNumberOrNull(billing?.conversion_fee);

  const paymentTermsDays = toNumberOrNull(billing?.payment_terms_days);
  const earlyPaymentDiscount = toNumberOrNull(billing?.early_payment_discount);
  const earlyPaymentDiscountDays = toNumberOrNull(billing?.early_payment_discount_days);

  const taxExempt = billing?.tax_exempt;
  const vatNumber = billing?.vat_number || null;
  const gstNumber = billing?.gst_number || null;
  const dunningEmailsSent = toNumberOrNull(billing?.dunning_emails_sent);
  const lastDunningEmailSent = asIsoOrNull(billing?.last_dunning_email_sent);
  const collectionStatus = billing?.collection_status || null;
  const writeOffAmount = toNumberOrNull(billing?.write_off_amount);
  const writeOffDate = asIsoOrNull(billing?.write_off_date);

  return (
    <div>
      <h2>Billing Metrics</h2>
      {err ? <div style={{ color: "crimson" }}>{err}</div> : null}
      <button onClick={refresh} style={{ marginBottom: 12 }}>Refresh</button>
      {billing ? (
        <div style={{ border: "1px solid #eee", borderRadius: 8, padding: 12 }}>
          <div><b>Currency:</b> {currency}</div>

          {(recurring != null || billingFrequency || nextBillingDate || trialEndDate) ? (
            <>
              <div style={{ marginTop: 12 }}><b>Subscription / recurring</b></div>
              <div style={{ border: "1px solid #eee", borderRadius: 8, padding: 10, marginTop: 8 }}>
                <div><b>Recurring:</b> {recurring == null ? "-" : (recurring ? "yes" : "no")}</div>
                <div><b>Frequency:</b> {billingFrequency || "-"}</div>
                <div><b>Next billing date:</b> {nextBillingDate || "-"}</div>
                <div><b>Trial end date:</b> {trialEndDate || "-"}</div>
              </div>
            </>
          ) : null}

          {(baseCurrency || customerCurrency || exchangeRate != null || conversionFee != null) ? (
            <>
              <div style={{ marginTop: 12 }}><b>Multi-currency</b></div>
              <div style={{ border: "1px solid #eee", borderRadius: 8, padding: 10, marginTop: 8 }}>
                <div><b>Base currency:</b> {baseCurrency || "-"}</div>
                <div><b>Customer currency:</b> {customerCurrency || "-"}</div>
                <div><b>Exchange rate:</b> {exchangeRate == null ? "-" : String(exchangeRate)}</div>
                <div><b>Conversion fee:</b> {conversionFee == null ? "-" : formatMoney(baseCurrency || currency, conversionFee)}</div>
              </div>
            </>
          ) : null}

          {(paymentTermsDays != null || earlyPaymentDiscount != null || earlyPaymentDiscountDays != null) ? (
            <>
              <div style={{ marginTop: 12 }}><b>Payment terms</b></div>
              <div style={{ border: "1px solid #eee", borderRadius: 8, padding: 10, marginTop: 8 }}>
                <div><b>Terms days:</b> {paymentTermsDays == null ? "-" : String(paymentTermsDays)}</div>
                <div><b>Early payment discount:</b> {earlyPaymentDiscount == null ? "-" : formatPercent(earlyPaymentDiscount)}</div>
                <div><b>Early payment discount days:</b> {earlyPaymentDiscountDays == null ? "-" : String(earlyPaymentDiscountDays)}</div>
              </div>
            </>
          ) : null}

          {(taxExempt != null || vatNumber || gstNumber) ? (
            <>
              <div style={{ marginTop: 12 }}><b>Compliance</b></div>
              <div style={{ border: "1px solid #eee", borderRadius: 8, padding: 10, marginTop: 8 }}>
                <div><b>Tax exempt:</b> {taxExempt == null ? "-" : (taxExempt ? "yes" : "no")}</div>
                <div><b>VAT number:</b> {vatNumber || "-"}</div>
                <div><b>GST number:</b> {gstNumber || "-"}</div>
              </div>
            </>
          ) : null}

          {(dunningEmailsSent != null || lastDunningEmailSent || collectionStatus || writeOffAmount != null || writeOffDate) ? (
            <>
              <div style={{ marginTop: 12 }}><b>Dunning / collections</b></div>
              <div style={{ border: "1px solid #eee", borderRadius: 8, padding: 10, marginTop: 8 }}>
                <div><b>Dunning emails sent:</b> {dunningEmailsSent == null ? "-" : String(dunningEmailsSent)}</div>
                <div><b>Last dunning email:</b> {lastDunningEmailSent || "-"}</div>
                <div><b>Collection status:</b> {collectionStatus || "-"}</div>
                <div><b>Write-off amount:</b> {writeOffAmount == null ? "-" : formatMoney(currency, writeOffAmount)}</div>
                <div><b>Write-off date:</b> {writeOffDate || "-"}</div>
              </div>
            </>
          ) : null}

          {invoiceSummary?.current_period ? (
            <>
              <div style={{ marginTop: 12 }}><b>Invoice summary (current period)</b></div>
              <div style={{ border: "1px solid #eee", borderRadius: 8, padding: 10, marginTop: 8 }}>
                <div><b>Period:</b> {invoiceSummary.current_period.month || "-"}</div>
                <div><b>Total invoiced:</b> {formatMoney(currency, invoiceSummary.current_period.total_invoiced)}</div>
                <div><b>Total paid:</b> {formatMoney(currency, invoiceSummary.current_period.total_paid)}</div>
                <div><b>Outstanding:</b> {formatMoney(currency, invoiceSummary.current_period.total_outstanding)}</div>
                <div><b>Overdue:</b> {formatMoney(currency, invoiceSummary.current_period.total_overdue)}</div>
                <div><b>MRR:</b> {formatMoney(currency, invoiceSummary.current_period.mrr)}</div>
                <div><b>ARR:</b> {formatMoney(currency, invoiceSummary.current_period.arr)}</div>
                <div><b>New business:</b> {formatMoney(currency, invoiceSummary.current_period.new_business)}</div>
                <div><b>Upgrade:</b> {formatMoney(currency, invoiceSummary.current_period.upgrade_amount)}</div>
                <div><b>Downgrade:</b> {formatMoney(currency, invoiceSummary.current_period.downgrade_amount)}</div>
                <div><b>Churn:</b> {formatMoney(currency, invoiceSummary.current_period.churn_amount)}</div>
              </div>
            </>
          ) : null}

          {Array.isArray(invoiceSummary?.customer_totals) && invoiceSummary.customer_totals.length ? (
            <>
              <div style={{ marginTop: 12 }}><b>Customer totals</b></div>
              <div style={{ overflowX: "auto", marginTop: 8 }}>
                <table cellPadding={6} style={{ borderCollapse: "collapse", width: "100%" }}>
                  <thead>
                    <tr>
                      <th align="left">Customer</th>
                      <th align="left">Plan</th>
                      <th align="left">Status</th>
                      <th align="left">Total invoiced</th>
                      <th align="left">Total paid</th>
                      <th align="left">Balance</th>
                      <th align="left">MRR</th>
                    </tr>
                  </thead>
                  <tbody>
                    {invoiceSummary.customer_totals.slice(0, 50).map((c) => (
                      <tr key={c.customer_id || c.customerId} style={{ borderTop: "1px solid #eee" }}>
                        <td>{c.customer_name || c.customerName || c.customer_id || c.customerId}</td>
                        <td>{c.plan || "-"}</td>
                        <td>{c.status || "-"}</td>
                        <td>{formatMoney(currency, c.total_invoiced ?? c.totalInvoiced)}</td>
                        <td>{formatMoney(currency, c.total_paid ?? c.totalPaid)}</td>
                        <td>{formatMoney(currency, c.balance)}</td>
                        <td>{formatMoney(currency, c.mrr)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <div style={{ marginTop: 6, color: "#666" }}>Showing up to 50 customers.</div>
              </div>
            </>
          ) : null}

          {(topCustomersByRevenue.length || fallbackTopCustomersList.length) ? (
            <>
              <div style={{ marginTop: 12 }}><b>Top customers by revenue</b></div>
              <div style={{ overflowX: "auto", marginTop: 8 }}>
                <table cellPadding={6} style={{ borderCollapse: "collapse", width: "100%" }}>
                  <thead>
                    <tr>
                      <th align="left">Customer</th>
                      <th align="left">Plan</th>
                      <th align="left">Status</th>
                      <th align="left">Total invoiced</th>
                      <th align="left">Total paid</th>
                      <th align="left">Balance</th>
                      <th align="left">MRR</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(topCustomersByRevenue.length ? topCustomersByRevenue : fallbackTopCustomersList).map((c) => (
                      <tr key={c.customerId || c.customerName} style={{ borderTop: "1px solid #eee" }}>
                        <td>{c.customerName || c.customerId}</td>
                        <td>{c.plan || "-"}</td>
                        <td>{c.status || "-"}</td>
                        <td>{formatMoney(currency, c.totalInvoiced)}</td>
                        <td>{c.totalPaid != null ? formatMoney(currency, c.totalPaid) : "-"}</td>
                        <td>{c.balance != null ? formatMoney(currency, c.balance) : "-"}</td>
                        <td>{c.mrr != null ? formatMoney(currency, c.mrr) : "-"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <div style={{ marginTop: 6, color: "#666" }}>Showing top 10 customers by total invoiced.</div>
              </div>
            </>
          ) : null}

          {invoiceSummary?.tax_summary ? (
            <>
              <div style={{ marginTop: 12 }}><b>Tax summary</b></div>
              <div style={{ border: "1px solid #eee", borderRadius: 8, padding: 10, marginTop: 8 }}>
                <div><b>Total taxable:</b> {formatMoney(currency, invoiceSummary.tax_summary.total_taxable)}</div>
                <div><b>Total tax:</b> {formatMoney(currency, invoiceSummary.tax_summary.total_tax)}</div>
              </div>
              {Array.isArray(invoiceSummary.tax_summary.by_jurisdiction) && invoiceSummary.tax_summary.by_jurisdiction.length ? (
                <div style={{ overflowX: "auto", marginTop: 8 }}>
                  <table cellPadding={6} style={{ borderCollapse: "collapse", width: "100%" }}>
                    <thead>
                      <tr>
                        <th align="left">Country</th>
                        <th align="left">State</th>
                        <th align="left">Tax rate</th>
                        <th align="left">Tax amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {invoiceSummary.tax_summary.by_jurisdiction.slice(0, 50).map((j, idx) => (
                        <tr key={idx} style={{ borderTop: "1px solid #eee" }}>
                          <td>{j.country || "-"}</td>
                          <td>{j.state || "-"}</td>
                          <td>{formatPercent(j.tax_rate)}</td>
                          <td>{formatMoney(currency, j.tax_amount)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </>
          ) : null}

          {invoiceSummary?.discount_summary ? (
            <>
              <div style={{ marginTop: 12 }}><b>Discount summary</b></div>
              <div style={{ border: "1px solid #eee", borderRadius: 8, padding: 10, marginTop: 8 }}>
                <div><b>Total discounts:</b> {formatMoney(currency, invoiceSummary.discount_summary.total_discounts)}</div>
                {invoiceSummary.discount_summary.by_type && typeof invoiceSummary.discount_summary.by_type === "object" ? (
                  <div><b>By type:</b> {Object.entries(invoiceSummary.discount_summary.by_type).map(([k, v]) => `${k}:${formatMoney(currency, v)}`).join("  ")}</div>
                ) : null}
              </div>
            </>
          ) : null}

          <div style={{ marginTop: 12 }}><b>Invoice summary</b></div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 10, marginTop: 8 }}>
            <div style={{ border: "1px solid #eee", borderRadius: 8, padding: 10 }}>
              <div><b>Total invoices:</b> {invoiceRows.length}</div>
              <div><b>By status:</b> {Object.keys(invoiceCountsByStatus).length ? Object.entries(invoiceCountsByStatus).map(([k, v]) => `${k}:${v}`).join("  ") : "(none)"}</div>
            </div>
            <div style={{ border: "1px solid #eee", borderRadius: 8, padding: 10 }}>
              <div><b>Total invoiced:</b> {formatMoney(currency, totals.totalInvoiced)}</div>
              <div><b>Total paid:</b> {formatMoney(currency, totals.totalPaid)}</div>
              <div><b>Outstanding:</b> {formatMoney(currency, totals.totalOutstanding)}</div>
              <div><b>Overdue:</b> {formatMoney(currency, totals.totalOverdue)}</div>
            </div>
            <div style={{ border: "1px solid #eee", borderRadius: 8, padding: 10 }}>
              <div><b>Last invoice:</b> {lastIssuedAt || "-"}</div>
              <div><b>Last payment:</b> {lastPaidAt || "-"}</div>
              <div><b>Next due:</b> {nextDue || "-"}</div>
            </div>
          </div>

          <div style={{ marginTop: 12 }}><b>Recent invoices</b></div>
          {invoiceRows.length ? (
            <div style={{ overflowX: "auto", marginTop: 8 }}>
              <table cellPadding={6} style={{ borderCollapse: "collapse", width: "100%" }}>
                <thead>
                  <tr>
                    <th align="left">Status</th>
                    <th align="left">Amount</th>
                    <th align="left">Issued</th>
                    <th align="left">Due</th>
                    <th align="left">Paid</th>
                  </tr>
                </thead>
                <tbody>
                  {invoiceRows.slice(0, 25).map((r, idx) => (
                    <tr key={idx} style={{ borderTop: "1px solid #eee" }}>
                      <td>{r.status}</td>
                      <td>{formatMoney(currency, r.amount)}</td>
                      <td>{r.issuedAt || "-"}</td>
                      <td>{r.due || "-"}</td>
                      <td>{r.paidAt || "-"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div style={{ marginTop: 6, color: "#666" }}>Showing latest 25 invoices.</div>
            </div>
          ) : (
            <div style={{ marginTop: 6, color: "#666" }}>(no invoices)</div>
          )}

          <div style={{ marginTop: 12 }}><b>Usage summary</b></div>
          <div style={{ border: "1px solid #eee", borderRadius: 8, padding: 10, marginTop: 8 }}>
            <div><b>Usage records:</b> {usageRecords.length}</div>
            {usageSummary ? (
              <>
                <div><b>Current period:</b> {usageSummary.current_period || "-"}</div>
                <div><b>Total amount:</b> {formatMoney(currency, usageSummary.total_amount)}</div>
                <div><b>Total customers:</b> {usageSummary.total_customers != null ? String(usageSummary.total_customers) : "-"}</div>
                <div><b>Total usage records:</b> {usageSummary.total_usage_records != null ? String(usageSummary.total_usage_records) : "-"}</div>
              </>
            ) : null}
            <div><b>Numeric totals detected:</b> {usageKeys.length}</div>
            {usageKeys.length ? (
              <div style={{ marginTop: 8, overflowX: "auto" }}>
                <table cellPadding={6} style={{ borderCollapse: "collapse", width: "100%" }}>
                  <thead>
                    <tr>
                      <th align="left">Metric</th>
                      <th align="left">Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {usageKeys.slice(0, 50).map((k) => (
                      <tr key={k} style={{ borderTop: "1px solid #eee" }}>
                        <td>{k}</td>
                        <td>{String(usageNumericTotals[k])}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <div style={{ marginTop: 6, color: "#666" }}>Showing up to 50 numeric metrics.</div>
              </div>
            ) : (
              <div style={{ marginTop: 6, color: "#666" }}>(no numeric usage metrics detected)</div>
            )}
          </div>

          {usageMetricRows.length ? (
            <>
              <div style={{ marginTop: 12 }}><b>Usage metrics (by meter)</b></div>
              <div style={{ overflowX: "auto", marginTop: 8 }}>
                <table cellPadding={6} style={{ borderCollapse: "collapse", width: "100%" }}>
                  <thead>
                    <tr>
                      <th align="left">Meter</th>
                      <th align="left">Total</th>
                      <th align="left">Customers</th>
                      <th align="left">Amount</th>
                      <th align="left">Avg/customer</th>
                      <th align="left">P95/customer</th>
                      <th align="left">MoM growth</th>
                    </tr>
                  </thead>
                  <tbody>
                    {usageMetricRows.slice(0, 50).map((m) => (
                      <tr key={m.metricId} style={{ borderTop: "1px solid #eee" }}>
                        <td>{m.metricId}</td>
                        <td>{formatNumber(m.total, { maximumFractionDigits: 2 })}</td>
                        <td>{m.customers != null ? String(m.customers) : "-"}</td>
                        <td>{formatMoney(currency, m.amount)}</td>
                        <td>{formatNumber(m.averagePerCustomer, { maximumFractionDigits: 2 })}</td>
                        <td>{formatNumber(m.p95PerCustomer, { maximumFractionDigits: 2 })}</td>
                        <td>{m.momGrowth == null ? "-" : formatPercent(m.momGrowth)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <div style={{ marginTop: 6, color: "#666" }}>Showing up to 50 meters (sorted by amount).</div>
              </div>
            </>
          ) : null}

          {(topMetersByCost.length || fallbackTopMetersFromUsageRecords.length) ? (
            <>
              <div style={{ marginTop: 12 }}><b>Top meters by cost</b></div>
              <div style={{ overflowX: "auto", marginTop: 8 }}>
                <table cellPadding={6} style={{ borderCollapse: "collapse", width: "100%" }}>
                  <thead>
                    <tr>
                      <th align="left">Meter</th>
                      <th align="left">Amount</th>
                      <th align="left">Total</th>
                      <th align="left">Customers</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(topMetersByCost.length ? topMetersByCost : fallbackTopMetersFromUsageRecords).map((m) => (
                      <tr key={m.metricId} style={{ borderTop: "1px solid #eee" }}>
                        <td>{m.metricId}</td>
                        <td>{formatMoney(currency, m.amount)}</td>
                        <td>{formatNumber(m.total, { maximumFractionDigits: 2 })}</td>
                        <td>{m.customers != null ? String(m.customers) : "-"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <div style={{ marginTop: 6, color: "#666" }}>Showing top 10 meters by amount.</div>
              </div>
            </>
          ) : null}

          {byTier.length ? (
            <>
              <div style={{ marginTop: 12 }}><b>Usage by customer tier</b></div>
              <div style={{ overflowX: "auto", marginTop: 8 }}>
                <table cellPadding={6} style={{ borderCollapse: "collapse", width: "100%" }}>
                  <thead>
                    <tr>
                      <th align="left">Tier</th>
                      <th align="left">Customers</th>
                      <th align="left">Total usage</th>
                      <th align="left">Total amount</th>
                      <th align="left">Avg MRR</th>
                    </tr>
                  </thead>
                  <tbody>
                    {byTier.slice(0, 50).map((t, idx) => (
                      <tr key={`${t.tier || "tier"}-${idx}`} style={{ borderTop: "1px solid #eee" }}>
                        <td>{t.tier || "-"}</td>
                        <td>{t.customers != null ? String(t.customers) : "-"}</td>
                        <td>{formatNumber(t.total_usage, { maximumFractionDigits: 2 })}</td>
                        <td>{formatMoney(currency, t.total_amount)}</td>
                        <td>{formatMoney(currency, t.avg_mrr)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : null}

          {usageSummary?.peak_usage ? (
            <>
              <div style={{ marginTop: 12 }}><b>Peak usage</b></div>
              <div style={{ border: "1px solid #eee", borderRadius: 8, padding: 10, marginTop: 8 }}>
                <div><b>Timestamp:</b> {asIsoOrNull(usageSummary.peak_usage.timestamp) || "-"}</div>
                <div><b>Metric:</b> {usageSummary.peak_usage.metric || "-"}</div>
                <div><b>Value:</b> {usageSummary.peak_usage.value != null ? String(usageSummary.peak_usage.value) : "-"}</div>
                <div><b>Customer:</b> {usageSummary.peak_usage.customer_id || "-"}</div>
              </div>
            </>
          ) : null}

          {usageSummary?.forecast_next_period ? (
            <>
              <div style={{ marginTop: 12 }}><b>Forecast next period</b></div>
              <div style={{ border: "1px solid #eee", borderRadius: 8, padding: 10, marginTop: 8 }}>
                <div><b>Total amount:</b> {formatMoney(currency, usageSummary.forecast_next_period.total_amount)}</div>
                <div><b>Growth rate:</b> {formatPercent(usageSummary.forecast_next_period.growth_rate)}</div>
                <div><b>Confidence interval:</b> {Array.isArray(usageSummary.forecast_next_period.confidence_interval) ? usageSummary.forecast_next_period.confidence_interval.map((x) => formatMoney(currency, x)).join(" — ") : "-"}</div>
              </div>
            </>
          ) : null}

          <div style={{ marginTop: 12 }}><b>Raw usage</b></div>
          <pre style={{ whiteSpace: "pre-wrap" }}>{JSON.stringify(usageRecords || [], null, 2)}</pre>
          <div style={{ marginTop: 12 }}><b>Raw invoices</b></div>
          <pre style={{ whiteSpace: "pre-wrap" }}>{JSON.stringify(invoices || [], null, 2)}</pre>

          {invoiceSummary ? (
            <>
              <div style={{ marginTop: 12 }}><b>Raw invoice summary</b></div>
              <pre style={{ whiteSpace: "pre-wrap" }}>{JSON.stringify(invoiceSummary, null, 2)}</pre>
            </>
          ) : null}

          {usageSummary ? (
            <>
              <div style={{ marginTop: 12 }}><b>Raw usage summary</b></div>
              <pre style={{ whiteSpace: "pre-wrap" }}>{JSON.stringify(usageSummary, null, 2)}</pre>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
