import { useEffect, useState } from "react";
import { apiFetch } from "../services/api";
import { normalizeCommentLanguage } from "./comments/commentLanguage";

type Device = { id: string; browser: string | null; operatingSystem: string | null; deviceType: string | null; ipAddress: string | null; trustedUntil: string; lastSeenAt: string };
type LoginRecord = { id: string; event: string; ipAddress: string | null; browser: string | null; operatingSystem: string | null; deviceType: string | null; city: string | null; state: string | null; country: string | null; successful: boolean; verified: boolean; createdAt: string };
type SecurityAction = "profile" | "theme" | "language" | null;

export default function SecurityDashboard({ token, onTheme, onProfile }: { token: string; onTheme: (preference: "AUTO" | "LIGHT" | "DARK") => void; onProfile: (name: string) => void }) {
  const [devices, setDevices] = useState<Device[]>([]);
  const [history, setHistory] = useState<LoginRecord[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [action, setAction] = useState<SecurityAction>(null);
  const [revokingDeviceId, setRevokingDeviceId] = useState<string | null>(null);
  const [preferredLanguage, setPreferredLanguage] = useState("en");
  const [themePreference, setThemePreference] = useState("AUTO");
  const [profile, setProfile] = useState({ name: "", avatarUrl: "", location: "" });

  const load = async () => {
    setLoading(true);
    setLoaded(false);
    setError("");
    try {
      const response = await apiFetch("/security/account", token) as { data: { trustedDevices: Device[]; loginHistory: LoginRecord[]; preferences: { theme: string; preferredLanguage: string; name: string; avatarUrl: string | null; location: string | null } | null } };
      setLoaded(true);
      setDevices(response.data.trustedDevices);
      setHistory(response.data.loginHistory);
      setPreferredLanguage(normalizeCommentLanguage(response.data.preferences?.preferredLanguage ?? "en"));
      setThemePreference(response.data.preferences?.theme ?? "AUTO");
      setProfile({ name: response.data.preferences?.name ?? "", avatarUrl: response.data.preferences?.avatarUrl ?? "", location: response.data.preferences?.location ?? "" });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to load account security.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); }, [token]);

  const setPreference = async (theme: "AUTO" | "LIGHT" | "DARK") => {
    const previousPreference = themePreference;
    setAction("theme"); setError(""); setNotice("");
    try {
      const response = await apiFetch("/security/theme", token, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ theme }) }) as { data: { preference: string; theme: string } };
      setThemePreference(response.data.preference);
      onTheme(response.data.preference as "AUTO" | "LIGHT" | "DARK");
      setNotice("Theme preference saved.");
    } catch (cause) {
      setThemePreference(previousPreference);
      setError(cause instanceof Error ? cause.message : "Unable to save theme.");
    } finally { setAction(null); }
  };

  const saveLanguage = async () => {
    const normalized = normalizeCommentLanguage(preferredLanguage);
    setPreferredLanguage(normalized); setAction("language"); setError(""); setNotice("");
    try {
      await apiFetch("/security/language", token, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ preferredLanguage: normalized }) });
      setNotice("Preferred language saved.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to save language preference.");
    } finally { setAction(null); }
  };

  const revoke = async (device: Device) => {
    setRevokingDeviceId(device.id); setError(""); setNotice("");
    try {
      await apiFetch(`/security/devices/${encodeURIComponent(device.id)}`, token, { method: "DELETE" });
      setDevices((current) => current.filter((item) => item.id !== device.id));
      setNotice("Trusted device revoked for future sign-ins. Existing access tokens on that device remain valid until they expire.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to remove device.");
    } finally { setRevokingDeviceId(null); }
  };

  const saveProfile = async () => {
    setAction("profile"); setError(""); setNotice("");
    try {
      const response = await apiFetch("/security/profile", token, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(profile) }) as { data: { name: string } };
      onProfile(response.data.name);
      setNotice("Profile saved.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to save profile.");
    } finally { setAction(null); }
  };

  return <section className="panel security-dashboard" aria-labelledby="security-dashboard-heading">
    <h2 id="security-dashboard-heading">Account security</h2>
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {loading ? <p role="status">Loading account security…</p> : !loaded ? <button type="button" onClick={() => void load()}>Retry loading account security</button> : <>
      <section className="security-section" aria-labelledby="security-profile-heading">
        <h3 id="security-profile-heading">Comment profile</h3>
        <div className="security-fields">
          <div className="security-field"><label htmlFor="profile-name">Display name</label><input id="profile-name" value={profile.name} maxLength={80} onChange={(event) => setProfile({ ...profile, name: event.target.value })} /></div>
          <div className="security-field"><label htmlFor="profile-avatar">Profile image URL</label><input id="profile-avatar" type="url" value={profile.avatarUrl} maxLength={1000} onChange={(event) => setProfile({ ...profile, avatarUrl: event.target.value })} /></div>
          <div className="security-field"><label htmlFor="profile-location">Location</label><input id="profile-location" value={profile.location} maxLength={120} onChange={(event) => setProfile({ ...profile, location: event.target.value })} /></div>
        </div>
        <button type="button" disabled={action !== null} onClick={() => void saveProfile()}>{action === "profile" ? "Saving profile…" : "Save profile"}</button>
      </section>

      <section className="security-section" aria-labelledby="security-preferences-heading">
        <h3 id="security-preferences-heading">Preferences</h3>
        <div className="security-fields">
          <div className="security-field">
            <label htmlFor="theme-preference">Theme preference</label>
            <select id="theme-preference" value={themePreference} disabled={action !== null} onChange={(event) => void setPreference(event.target.value as "AUTO" | "LIGHT" | "DARK")}>
              <option value="AUTO">System preference</option><option value="LIGHT">Light</option><option value="DARK">Dark</option>
            </select>
          </div>
          <div className="security-field">
            <label htmlFor="preferred-language">Preferred language for comment translation</label>
            <input id="preferred-language" value={preferredLanguage} maxLength={35} onChange={(event) => setPreferredLanguage(event.target.value)} />
          </div>
        </div>
        <button type="button" disabled={action !== null} onClick={() => void saveLanguage()}>{action === "language" ? "Saving language…" : "Save language"}</button>
      </section>

      <section className="security-section" aria-labelledby="trusted-devices-heading">
        <h3 id="trusted-devices-heading">Trusted devices</h3>
        <p className="muted">Browser and network details can change and are used as verification signals, not proof of identity. Revoking a device requires email verification at its next sign-in; it does not sign out an existing session.</p>
        {devices.length === 0 ? <p className="muted">No trusted devices are currently recorded.</p> : <div className="security-list">{devices.map((device) => <article className="security-record" key={device.id}>
          <span>{device.browser ?? "Unknown browser"} · {device.operatingSystem ?? "Unknown OS"} · {device.deviceType ?? "Device"} · {device.ipAddress ?? "IP unavailable"} · trusted until {new Date(device.trustedUntil).toLocaleString()}</span>
          <button type="button" disabled={revokingDeviceId !== null} onClick={() => void revoke(device)}>{revokingDeviceId === device.id ? "Revoking…" : "Revoke"}</button>
        </article>)}</div>}
      </section>

      <section className="security-section" aria-labelledby="login-history-heading">
        <h3 id="login-history-heading">Login history</h3>
        {history.length === 0 ? <p className="muted">No login activity is available.</p> : <div className="security-list">{history.map((record) => <article className="security-record" key={record.id}>
          <span>{new Date(record.createdAt).toLocaleString()} · {record.event} · {record.browser ?? "Unknown browser"} / {record.operatingSystem ?? "Unknown OS"} / {record.deviceType ?? "Device"} · {record.ipAddress ?? "IP unavailable"} · {record.city ? `${record.city}, ${record.state ?? ""} ${record.country ?? ""}` : "Location unavailable"}</span>
          <strong>{record.successful ? "Successful login" : /FAILED|INVALID|MISMATCH|DELIVERY_FAILED/u.test(record.event) ? "Failed or blocked" : "Verification required"}</strong>
        </article>)}</div>}
      </section>
      <section className="security-section" aria-labelledby="active-sessions-heading">
        <h3 id="active-sessions-heading">Active sessions</h3>
        <p className="muted">This account uses one-hour stateless access tokens and has no persisted session registry. Signing out clears this browser's saved token, but cannot immediately revoke a copied token. Immediate session revocation requires a persisted session design.</p>
      </section>
    </>}
  </section>;
}
