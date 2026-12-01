import { useEffect, useState } from "react";
import { API_BASE_URL, apiFetch } from "../services/api";
import { getBillingRecordDisplayStatus } from "./subscriptionDisplay";
import { formatISTDateTime } from "../services/dateTimeFormat";

type BillingRecord = {
  id: string;
  plan: string;
  billingPeriod: string;
  status: string;
  amountPaise: number;
  currency: string;
  razorpayOrderId: string | null;
  razorpayPaymentId: string | null;
  invoiceNumber: string | null;
  startedAt: string | null;
  expiresAt: string | null;
  nextRenewalAt: string | null;
  renewalEnabled: boolean;
};
type CurrentSubscription = { plan: string; status: string; expiresAt: string | null; nextRenewalAt?: string | null; renewalEnabled?: boolean };

export default function SubscriptionHistory({ token }: { token: string }) {
  const [records, setRecords] = useState<BillingRecord[]>([]);
  const [current, setCurrent] = useState<CurrentSubscription | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [receiptBusy, setReceiptBusy] = useState<string | null>(null);
  const load = async () => {
    const [history, subscription] = await Promise.all([
      apiFetch("/subscriptions/history", token),
      apiFetch("/subscriptions/me", token),
    ]);
    setRecords((history as { data: BillingRecord[] }).data);
    setCurrent((subscription as { data: CurrentSubscription }).data);
  };
  useEffect(() => {
    let active = true;
    void load()
      .then(() => { if (active) setError(""); })
      .catch((cause: unknown) => { if (active) setError(cause instanceof Error ? cause.message : "Unable to load billing history."); });
    return () => { active = false; };
  }, [token]);
  const cancel = async () => {
    if (!window.confirm("Schedule this subscription to end at expiry? Premium access remains available through the expiry date.")) return;
    setBusy(true);
    try { await apiFetch("/subscriptions/cancel", token, { method: "POST" }); await load(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to cancel this subscription."); }
    finally { setBusy(false); }
  };
  const retryReceipt = async (record: BillingRecord) => {
    setReceiptBusy(record.id);
    setError("");
    try {
      await apiFetch(`/subscriptions/${encodeURIComponent(record.id)}/receipt`, token, { method: "POST" });
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to resend the receipt."); }
    finally { setReceiptBusy(null); }
  };
  const downloadInvoice = async (record: BillingRecord) => {
    setReceiptBusy(record.id);
    setError("");
    try {
      const response = await fetch(`${API_BASE_URL}/subscriptions/${encodeURIComponent(record.id)}/invoice`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({})) as { message?: string };
        throw new Error(result.message ?? `Invoice request failed: ${response.status}`);
      }
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = `${record.invoiceNumber ?? "vidora-receipt"}.html`;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to download the receipt."); }
    finally { setReceiptBusy(null); }
  };
  return (
    <section className="panel subscription-history-panel">
      <div className="section-heading subscription-history-heading">
        <div><span className="downloads-kicker">YOUR ACCOUNT</span><h2>Subscription &amp; billing</h2></div>
        <p>Review access dates, receipts, and renewal settings.</p>
      </div>
      {error && <p role="alert">{error}</p>}
      {current && <div className="subscription-current-card" aria-live="polite">
        <div><span className="downloads-kicker">CURRENT SUBSCRIPTION</span><h3>{current.plan} <span className={`subscription-status-pill subscription-status-${current.status.toLowerCase()}`}>{current.status}</span></h3>
          {current.expiresAt && <p>Access until <strong>{formatISTDateTime(current.expiresAt)}</strong></p>}
          {current.status === "CANCELLED" && <p>Renewal is off. Your {current.plan} access is scheduled to end at the expiry date above.</p>}
          {current.status === "ACTIVE" && current.nextRenewalAt && <p>{current.renewalEnabled ? "Next renewal" : "Auto-renew is off. Renew manually by"} <strong>{formatISTDateTime(current.nextRenewalAt)}</strong></p>}
        </div>
        {current.status === "ACTIVE" && <button className="continue-button" type="button" disabled={busy} onClick={() => void cancel()}>{busy ? "Cancelling…" : "End at expiry"}</button>}
      </div>}
      {records.length === 0 && !error && <p>No payments or subscriptions yet.</p>}
      <div className="subscription-record-list">
      {records.map((record) => <article className="subscription-record-card" key={record.id}>
        <div className="subscription-record-main"><div className="subscription-record-heading"><strong>{record.plan} <span>{record.billingPeriod.toLowerCase()}</span></strong>
          <span className={`subscription-status-pill subscription-status-${(record.status === "FAILED" || record.status === "CANCELLED") && record.razorpayPaymentId && !record.invoiceNumber ? "refund_required" : record.status.toLowerCase()}`}>
            {(record.status === "FAILED" || record.status === "CANCELLED") && record.razorpayPaymentId && !record.invoiceNumber
              ? "REFUND REQUIRED"
              : getBillingRecordDisplayStatus(record.status, record.expiresAt)}
          </span></div>
          <p>{(record.amountPaise / 100).toLocaleString("en-IN", { style: "currency", currency: record.currency })}</p>
          <small>{record.invoiceNumber ?? "Invoice pending"} · {record.razorpayPaymentId ? `Payment ${record.razorpayPaymentId}` : "No completed payment"}</small>
          {(record.status === "FAILED" || record.status === "CANCELLED") && record.razorpayPaymentId && !record.invoiceNumber && <p className="subscription-refund-note" role="status">
            This payment was captured but was not applied to your access. Contact support to arrange a refund and include the payment reference above.
          </p>}
          <div className="subscription-record-meta">
            {record.expiresAt && <span>Valid through {formatISTDateTime(record.expiresAt)}</span>}
            <span>{record.renewalEnabled ? "Automatic renewal enabled" : "Manual renewal"}</span>
            {(record.nextRenewalAt || (!record.renewalEnabled && record.expiresAt)) && <span>{record.renewalEnabled ? "Next renewal" : "Renew by"} {formatISTDateTime(record.nextRenewalAt ?? record.expiresAt!)}</span>}
          </div>
          {record.invoiceNumber && record.razorpayPaymentId && <div>
            <button className="continue-button" type="button" disabled={receiptBusy !== null} onClick={() => void downloadInvoice(record)}>{receiptBusy === record.id ? "Preparing…" : "Download receipt"}</button>
            <button className="continue-button" type="button" disabled={receiptBusy !== null} onClick={() => void retryReceipt(record)}>{receiptBusy === record.id ? "Sending…" : "Email receipt again"}</button>
          </div>}
        </div>
      </article>)}
      </div>
    </section>
  );
}
