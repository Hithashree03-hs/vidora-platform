
import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "../services/api";

type DownloadUsage = {
  plan: "FREE" | "BRONZE" | "SILVER" | "GOLD";
  used: number;
  limit: number | null;
  remaining: number | null;
  expiresAt: string | null;
};

type UsageResponse = {
  success: boolean;
  data?: DownloadUsage;
  message?: string;
};

export default function Downloads() {
  const [usage, setUsage] = useState<DownloadUsage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const loadUsage = useCallback(async () => {
    setLoading(true);
    setError("");

    try {
      const result = (await apiFetch("/downloads/usage")) as UsageResponse;

      if (!result.success || !result.data) {
        throw new Error(result.message || "Unable to load download usage.");
      }

      setUsage(result.data);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to load download usage."
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadUsage();
  }, [loadUsage]);

  if (loading) {
    return <main className="downloads-page"><p>Loading download usage...</p></main>;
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
    return <main className="downloads-page"><h1>Downloads</h1></main>;
  }

  const unlimited = usage.limit === null;

  return (
    <main className="downloads-page">
      <h1>Downloads</h1>
      <p>Manage your lesson downloads and daily allowance.</p>

      <section className="download-usage-card">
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

        {usage.expiresAt && (
          <p>
            Plan expires: {new Date(usage.expiresAt).toLocaleDateString()}
          </p>
        )}
      </section>

      <section>
        <h2>Lesson downloads</h2>
        <p>Select a downloadable lesson in My Learning to start an authorized download.</p>
      </section>

      {usage.plan === "FREE" && (
        <button onClick={() => window.location.assign("/subscriptions")}>
          Upgrade your plan
        </button>
      )}

      <button onClick={() => void loadUsage()}>Refresh usage</button>
    </main>
  );
}
