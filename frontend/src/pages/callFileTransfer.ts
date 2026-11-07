const FILE_SIZE_LIMIT = 10 * 1024 * 1024;
const allowedTypes: Record<string, { mime: string; accepted: Set<string> }> = {
  pdf: { mime: "application/pdf", accepted: new Set(["application/pdf"]) },
  png: { mime: "image/png", accepted: new Set(["image/png"]) },
  jpg: { mime: "image/jpeg", accepted: new Set(["image/jpeg", "image/jpg"]) },
  jpeg: { mime: "image/jpeg", accepted: new Set(["image/jpeg", "image/jpg"]) },
  gif: { mime: "image/gif", accepted: new Set(["image/gif"]) },
  webp: { mime: "image/webp", accepted: new Set(["image/webp"]) },
  txt: { mime: "text/plain", accepted: new Set(["text/plain"]) },
  csv: { mime: "text/csv", accepted: new Set(["text/csv", "application/csv", "application/vnd.ms-excel"]) },
  docx: { mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", accepted: new Set(["application/vnd.openxmlformats-officedocument.wordprocessingml.document"]) },
  xlsx: { mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", accepted: new Set(["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"]) },
  pptx: { mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", accepted: new Set(["application/vnd.openxmlformats-officedocument.presentationml.presentation"]) },
  mp3: { mime: "audio/mpeg", accepted: new Set(["audio/mpeg", "audio/mp3"]) },
  mp4: { mime: "video/mp4", accepted: new Set(["video/mp4"]) },
};

export type SharedFileMetadata = { name: string; mime: string; size: number };

export function validateSharedFileMetadata(nameValue: unknown, mimeValue: unknown, sizeValue: unknown): SharedFileMetadata | null {
  if (typeof nameValue !== "string" || typeof sizeValue !== "number" || !Number.isSafeInteger(sizeValue) || sizeValue <= 0 || sizeValue > FILE_SIZE_LIMIT) return null;
  if (mimeValue !== undefined && (typeof mimeValue !== "string" || mimeValue.length > 100)) return null;
  const name = nameValue.split(/[\\/]/u).pop()?.replace(/[\u0000-\u001f\u007f]/gu, "").trim().slice(0, 120) ?? "";
  if (!name || name !== nameValue.split(/[\\/]/u).pop()?.replace(/[\u0000-\u001f\u007f]/gu, "").trim()) return null;
  const extension = name.split(".").pop()?.toLowerCase() ?? "";
  const type = allowedTypes[extension];
  if (!type) return null;

  const declaredMime = typeof mimeValue === "string" ? mimeValue.trim().toLowerCase().split(";", 1)[0] : "";
  if (declaredMime && declaredMime !== "application/octet-stream" && !type.accepted.has(declaredMime)) return null;
  return { name, mime: type.mime, size: sizeValue };
}

export function isCompleteIncomingFile(incoming: { from: string; received: number; size: number } | undefined, senderId: string) {
  return Boolean(incoming && incoming.from === senderId && incoming.received === incoming.size);
}

export function getExpiredIncomingFileIds(files: Iterable<[string, { startedAt: number }]>, now: number, maxAge = 120_000) {
  return [...files].filter(([, file]) => now - file.startedAt > maxAge).map(([id]) => id);
}

export function retainRecentSharedFiles<T extends { url: string }>(current: T[], next: T, limit = 5) {
  const files = [...current, next];
  const evicted = files.splice(0, Math.max(0, files.length - limit));
  return { files, evicted };
}
