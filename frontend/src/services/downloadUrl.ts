import { API_BASE_URL } from "./api";

export function getAuthorizedDownloadUrl(candidate: unknown): string {
  if (typeof candidate !== "string") {
    throw new Error("The server did not return a download URL.");
  }

  let apiUrl: URL;
  let authorizedUrl: URL;
  try {
    apiUrl = new URL(API_BASE_URL);
    authorizedUrl = new URL(candidate);
  } catch {
    throw new Error("The server returned an invalid download URL.");
  }

  const downloadPathPrefix = `${apiUrl.pathname.replace(/\/$/u, "")}/downloads/file/`;
  const tokenPath = authorizedUrl.pathname.slice(downloadPathPrefix.length);
  if (
    authorizedUrl.origin !== apiUrl.origin ||
    !authorizedUrl.pathname.startsWith(downloadPathPrefix) ||
    !tokenPath || tokenPath.includes("/") || authorizedUrl.search || authorizedUrl.hash
  ) {
    throw new Error("The server returned an invalid download URL.");
  }

  return authorizedUrl.href;
}
