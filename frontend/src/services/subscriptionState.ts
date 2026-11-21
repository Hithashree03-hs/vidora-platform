export function isCurrentSubscriptionSnapshot(
  requestRevision: number,
  currentRevision: number,
): boolean {
  return requestRevision === currentRevision;
}

export function getCurrentPlanAction(plan: string, currentPlan: string): { label: string; disabled: boolean } {
  if (plan !== currentPlan) return { label: "Choose Plan", disabled: false };
  return plan === "FREE"
    ? { label: "Current plan", disabled: true }
    : { label: "Renew plan", disabled: false };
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
