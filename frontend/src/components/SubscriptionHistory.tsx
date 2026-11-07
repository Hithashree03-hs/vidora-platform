import { useEffect, useState } from "react";
import { API_BASE_URL, apiFetch } from "../services/api";
import { getBillingRecordDisplayStatus } from "./subscriptionDisplay";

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
  renewalEnabled: boolean;
};
type CurrentSubscription = { plan: string; status: string; expiresAt: string | null };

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
    if (!window.confirm("Cancel renewal for this subscription? Premium access remains until the expiry date.")) return;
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
    <section className="panel">
      <h2>Billing history</h2>
      {error && <p role="alert">{error}</p>}
      {current && <div aria-live="polite"><p>Current plan: {current.plan} · {current.status}{current.expiresAt ? ` · Access until ${new Date(current.expiresAt).toLocaleString()}` : ""}</p>
        {current.status === "ACTIVE" && <button type="button" disabled={busy} onClick={() => void cancel()}>{busy ? "Cancelling…" : "Cancel subscription"}</button>}
        {current.status === "CANCELLED" && <p>Renewal is cancelled; paid access remains until expiry.</p>}
      </div>}
      {records.length === 0 && !error && <p>No payments or subscriptions yet.</p>}
      {records.map((record) => <article className="lesson-row" key={record.id}>
        <div><strong>{record.plan} · {record.billingPeriod.toLowerCase()}</strong>
          <p>{getBillingRecordDisplayStatus(record.status, record.expiresAt)} · {(record.amountPaise / 100).toLocaleString("en-IN", { style: "currency", currency: record.currency })}</p>
          <small>{record.invoiceNumber ?? "Invoice pending"} · {record.razorpayPaymentId ? `Payment ${record.razorpayPaymentId}` : "No completed payment"}</small>
          {record.expiresAt && <p>Access until {new Date(record.expiresAt).toLocaleString()}</p>}
          <p>Renewal: {record.renewalEnabled ? "On" : "Off (renew manually)"}</p>
          {record.invoiceNumber && record.razorpayPaymentId && <div>
            <button type="button" disabled={receiptBusy !== null} onClick={() => void downloadInvoice(record)}>{receiptBusy === record.id ? "Preparing…" : "Download receipt"}</button>
            <button type="button" disabled={receiptBusy !== null} onClick={() => void retryReceipt(record)}>{receiptBusy === record.id ? "Sending…" : "Email receipt again"}</button>
          </div>}
        </div>
      </article>)}
    </section>
  );
}
