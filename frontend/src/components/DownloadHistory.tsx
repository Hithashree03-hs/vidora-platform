import { useEffect, useState } from "react";
import { apiFetch } from "../services/api";

export type DownloadStatus = "AUTHORIZED" | "STREAMING" | "COMPLETED" | "FAILED";

export function formatDownloadStatus(status: unknown): string {
  switch (status) {
    case "AUTHORIZED": return "Authorized";
    case "STREAMING": return "Downloading";
    case "COMPLETED": return "Completed";
    case "FAILED": return "Failed";
    default: return "Status unavailable";
  }
}

type DownloadRecord = {
  id: string;
  createdAt: string;
  status: DownloadStatus | string;
  plan: string;
  fileSizeBytes: number | null;
  lesson: { id: string; title: string; course: { title: string; thumbnail: string | null } };
};

export default function DownloadHistory({ token }: { token: string }) {
  const [records, setRecords] = useState<DownloadRecord[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    void apiFetch("/downloads/history", token)
      .then((response) => { if (active) setRecords((response as { data: DownloadRecord[] }).data); })
      .catch((cause: unknown) => { if (active) setError(cause instanceof Error ? cause.message : "Unable to load download history."); });
    return () => { active = false; };
  }, [token]);
  return (
    <section className="panel">
      <h2>Download history</h2>
      {error && <p role="alert">{error}</p>}
      {!error && records.length === 0 && <p>No downloads recorded yet.</p>}
      {records.map((record) => <article className="lesson-row" key={record.id}>
        {record.lesson.course.thumbnail && <img src={record.lesson.course.thumbnail} alt="" width={72} />}
        <div><strong>{record.lesson.title}</strong><p>{record.lesson.course.title}</p>
          <small>{new Date(record.createdAt).toLocaleString()} · {formatDownloadStatus(record.status)} · {record.plan} plan · {record.fileSizeBytes === null ? "File size unavailable" : `${(record.fileSizeBytes / 1024 / 1024).toFixed(1)} MB`}</small>
        </div>
      </article>)}
    </section>
  );
}
