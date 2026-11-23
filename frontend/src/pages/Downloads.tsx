import { useCallback, useEffect, useState } from "react";
import { fetchDownloadUsage, type DownloadUsage } from "../services/downloadService";
import { formatISTDateTime } from "../services/dateTimeFormat";
import DownloadHistory from "../components/DownloadHistory";

export default function Downloads({ token }: { token?: string }) {
  const [usage, setUsage] = useState<DownloadUsage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const loadUsage = useCallback(async () => {
    setLoading(true);
    setError("");

    try {
      const data = await fetchDownloadUsage(token || "");
      setUsage(data);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to load download usage.",
      );
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    if (token) {
      void loadUsage();
    } else {
      setLoading(false);
    }
  }, [token, loadUsage]);

  if (!token) {
    return (
      <main className="downloads-page">
        <h1>Downloads</h1>
        <p>Please log in to manage your lesson downloads and daily allowance.</p>
      </main>
    );
  }

  if (loading) {
    return (
      <main className="downloads-page">
        <p>Loading download usage...</p>
      </main>
    );
  }

  if (error) {
    return (
      <main className="downloads-page">
        <h1>Downloads</h1>
        <p role="alert">{error}</p>
        <button onClick={() => void loadUsage()}>Try again</button>
      </main>
    );
  }

  if (!usage) {
    return (
      <main className="downloads-page">
        <h1>Downloads</h1>
      </main>
    );
  }

  const unlimited = usage.limit === null;

  return (
    <main className="downloads-page">
      <h1>Downloads</h1>
      <p>Manage your lesson downloads and daily allowance.</p>

      <section className="download-usage-card panel">
        <p>YOUR CURRENT PLAN</p>
        <h2>{usage.plan}</h2>

        <p>
          Downloads used today: <strong>{usage.used}</strong>
        </p>

        <p>
          Daily limit: <strong>{unlimited ? "Unlimited" : usage.limit}</strong>
        </p>

        <p>
          Downloads remaining:{" "}
          <strong>
            {unlimited ? "Unlimited" : usage.remaining}
          </strong>
        </p>

        {!unlimited && usage.limit !== null && (
          <progress
            value={Math.min(usage.used, usage.limit)}
            max={Math.max(usage.limit, 1)}
            aria-label="Daily download usage"
          />
        )}

        {usage.monthlyQuota && (
          <p>
            Monthly quota: <strong>{usage.monthlyQuota.allowed === null ? "Unlimited" : `${usage.monthlyQuota.consumed} / ${usage.monthlyQuota.allowed} (${usage.monthlyQuota.remaining} remaining)`}</strong>
          </p>
        )}

        {usage.nextResetTime && (
          <p>
            Next daily quota reset: <strong>{formatISTDateTime(usage.nextResetTime)}</strong>
          </p>
        )}

        {usage.expiresAt && (
          <p>
            Plan expires: {new Date(usage.expiresAt).toLocaleDateString()}
          </p>
        )}

        <div style={{ marginTop: "1rem", display: "flex", gap: "0.5rem" }}>
          {usage.plan === "FREE" && (
            <button className="continue-button" onClick={() => window.location.assign("/subscriptions")}>
              Upgrade your plan
            </button>
          )}
          <button className="continue-button" onClick={() => void loadUsage()}>Refresh usage</button>
        </div>
      </section>

      <section className="panel">
        <h2>Lesson downloads</h2>
        <p>Select any downloadable lesson in My Learning or Explore Courses to save authorized MP4 files directly to your device.</p>
      </section>

      <DownloadHistory token={token} />
    </main>
  );
}
