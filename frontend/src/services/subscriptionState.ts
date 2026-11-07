export function isCurrentSubscriptionSnapshot(
  requestRevision: number,
  currentRevision: number,
): boolean {
  return requestRevision === currentRevision;
}

export function persistSubscriptionPlan<T extends { user: { plan: string } }>(
  auth: T | null,
  plan: string,
  storage: Pick<Storage, "setItem">,
): T | null {
  if (!auth) return auth;
  const updated = { ...auth, user: { ...auth.user, plan } } as T;
  storage.setItem("vidora-auth", JSON.stringify(updated));
  return updated;
}
