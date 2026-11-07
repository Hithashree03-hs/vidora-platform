export function validateExternalLearningUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error("Provide a valid absolute course or lesson URL.");
  }
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new Error("External learning links must use HTTPS and cannot contain credentials.");
  }
  return url.toString();
}

export function getSafeExternalLearningUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    return validateExternalLearningUrl(value);
  } catch {
    return null;
  }
}
