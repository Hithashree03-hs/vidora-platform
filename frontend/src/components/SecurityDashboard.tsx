import { formatISTDateTime } from "../services/dateTimeFormat";
import { useEffect, useState } from "react";
import { apiFetch } from "../services/api";
import { defaultCommentTranslationLanguages, getPreferredCommentLanguage, type CommentTranslationLanguage } from "../services/commentLanguages";
import type { ThemePreference } from "../services/themePreference";
import { normalizeCommentLanguage } from "./comments/commentLanguage";

type Device = { id: string; browser: string | null; operatingSystem: string | null; deviceType: string | null; deviceModel?: string | null; ipAddress: string | null; trustedUntil: string; lastSeenAt: string };
type LoginRecord = { id: string; event: string; ipAddress: string | null; browser: string | null; operatingSystem: string | null; deviceType: string | null; deviceModel?: string | null; city: string | null; state: string | null; country: string | null; successful: boolean; verified: boolean; createdAt: string };
type Session = { id: string; browser: string | null; operatingSystem: string | null; deviceType: string | null; deviceModel?: string | null; ipAddress: string | null; city: string | null; region: string | null; country: string | null; createdAt: string; lastSeenAt: string; expiresAt: string; isCurrent: boolean };
type SecurityNotification = {
  id: string;
  type: string;
  title: string;
  message: string;
  read: boolean;
  readAt: string | null;
  emailSent: boolean;
  ipAddress: string | null;
  browser: string | null;
  operatingSystem: string | null;
  deviceType: string | null;
  city: string | null;
  state: string | null;
  country: string | null;
  createdAt: string;
};
type SecurityAction = "profile" | "theme" | "language" | null;

function formatLocationParts(...parts: Array<string | null | undefined>): string {
  const formatted = parts.map((part) => part?.trim()).filter(Boolean).join(", ");
  return formatted || "Location unavailable";
}

export default function SecurityDashboard({ token, themePreference, onTheme, onProfile }: { token: string; themePreference: ThemePreference; onTheme: (preference: ThemePreference) => Promise<boolean>; onProfile: (name: string) => void }) {
  const [devices, setDevices] = useState<Device[]>([]);
  const [history, setHistory] = useState<LoginRecord[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [action, setAction] = useState<SecurityAction>(null);
  const [revokingDeviceId, setRevokingDeviceId] = useState<string | null>(null);
  const [revokingSessionId, setRevokingSessionId] = useState<string | null>(null);
  const [pendingRevokeSessionId, setPendingRevokeSessionId] = useState<string | null>(null);
  const [revokingOthers, setRevokingOthers] = useState(false);
  const [confirmRevokeOthers, setConfirmRevokeOthers] = useState(false);
  const [preferredLanguage, setPreferredLanguage] = useState("en");
  const [commentTranslationLanguages, setCommentTranslationLanguages] = useState(defaultCommentTranslationLanguages);
  const [profile, setProfile] = useState({ name: "", avatarUrl: "", location: "" });

  const [notifications, setNotifications] = useState<SecurityNotification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [notificationPage, setNotificationPage] = useState(1);
  const [notificationTotalPages, setNotificationTotalPages] = useState(1);
  const [unreadOnlyFilter, setUnreadOnlyFilter] = useState(false);
  const [loadingNotifications, setLoadingNotifications] = useState(false);
  const [markingNotificationId, setMarkingNotificationId] = useState<string | null>(null);
  const [markingAllNotifications, setMarkingAllNotifications] = useState(false);

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [passwordError, setPasswordError] = useState("");
  const [passwordNotice, setPasswordNotice] = useState("");
  const [isChangingPassword, setIsChangingPassword] = useState(false);

  const passwordCriteria = {
    minLength: newPassword.length >= 12,
    hasUpper: /[A-Z]/.test(newPassword),
    hasLower: /[a-z]/.test(newPassword),
    hasNumber: /[0-9]/.test(newPassword),
    hasSpecial: /[^A-Za-z0-9]/.test(newPassword),
    matches: newPassword.length > 0 && newPassword === confirmPassword,
  };
  const isPasswordValid =
    passwordCriteria.minLength &&
    passwordCriteria.hasUpper &&
    passwordCriteria.hasLower &&
    passwordCriteria.hasNumber &&
    passwordCriteria.hasSpecial;

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasswordError("");
    setPasswordNotice("");

    if (!currentPassword) {
      setPasswordError("Please enter your current password.");
      return;
    }
    if (!isPasswordValid) {
      setPasswordError("Please satisfy all password strength requirements.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError("New password and confirmation do not match.");
      return;
    }
    if (currentPassword === newPassword) {
      setPasswordError("New password cannot be the same as your current password.");
      return;
    }

    setIsChangingPassword(true);
    try {
      const response = await apiFetch("/security/password", token, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword, confirmPassword }),
      }) as { message?: string };

      setPasswordNotice(response.message || "Password changed successfully. All other active sessions have been signed out.");
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");

      // Refresh active sessions because other sessions were revoked
      try {
        const sessionsRes = await apiFetch("/security/sessions", token) as { data: Session[] };
        setSessions(sessionsRes.data);
      } catch {
        // ignore background refresh error
      }
      void loadNotifications(1, unreadOnlyFilter);
    } catch (err) {
      setPasswordError(err instanceof Error ? err.message : "Unable to change password.");
    } finally {
      setIsChangingPassword(false);
    }
  };

  const loadNotifications = async (page = 1, unreadOnly = false) => {
    setLoadingNotifications(true);
    try {
      const res = await apiFetch(`/security/notifications?page=${page}&limit=5&unreadOnly=${unreadOnly}`, token) as {
        data: {
          notifications: SecurityNotification[];
          pagination: { page: number; limit: number; total: number; totalPages: number };
          unreadCount: number;
        };
      };
      setNotifications(res.data.notifications);
      setUnreadCount(res.data.unreadCount);
      setNotificationPage(res.data.pagination.page);
      setNotificationTotalPages(res.data.pagination.totalPages);
    } catch (cause) {
      console.error("Unable to load security notifications:", cause);
    } finally {
      setLoadingNotifications(false);
    }
  };

  const handleMarkAsRead = async (notificationId: string) => {
    setMarkingNotificationId(notificationId);
    try {
      const res = await apiFetch(`/security/notifications/${notificationId}/read`, token, { method: "PATCH" }) as {
        data: { notification: SecurityNotification; unreadCount: number };
      };
      setNotifications((current) =>
        current.map((n) => (n.id === notificationId ? { ...n, read: true, readAt: res.data.notification.readAt } : n))
      );
      setUnreadCount(res.data.unreadCount);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to mark notification as read.");
    } finally {
      setMarkingNotificationId(null);
    }
  };

  const handleMarkAllAsRead = async () => {
    setMarkingAllNotifications(true);
    try {
      await apiFetch("/security/notifications/read-all", token, { method: "PATCH" });
      setNotifications((current) => current.map((n) => ({ ...n, read: true, readAt: new Date().toISOString() })));
      setUnreadCount(0);
      setNotice("All security notifications marked as read.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to mark all notifications as read.");
    } finally {
      setMarkingAllNotifications(false);
    }
  };

  const load = async () => {
    setLoading(true);
    setLoaded(false);
    setError("");
    try {
      const [accountRes, sessionsRes, languageRes] = await Promise.all([
        apiFetch("/security/account", token) as Promise<{ data: { trustedDevices: Device[]; loginHistory: LoginRecord[]; preferences: { theme: string; preferredLanguage: string; name: string; avatarUrl: string | null; location: string | null } | null } }>,
        apiFetch("/security/sessions", token) as Promise<{ data: Session[] }>,
        apiFetch("/comments/languages", token)
          .then((response) => response as { data?: CommentTranslationLanguage[] })
          .catch(() => null),
      ]);
      setLoaded(true);
      setDevices(accountRes.data.trustedDevices);
      setHistory(accountRes.data.loginHistory);
      setSessions(sessionsRes.data);
      const availableLanguages = languageRes?.data?.length
        ? languageRes.data
        : defaultCommentTranslationLanguages;
      setCommentTranslationLanguages(availableLanguages);
      setPreferredLanguage(getPreferredCommentLanguage(accountRes.data.preferences?.preferredLanguage ?? "en", availableLanguages));
      setProfile({ name: accountRes.data.preferences?.name ?? "", avatarUrl: accountRes.data.preferences?.avatarUrl ?? "", location: accountRes.data.preferences?.location ?? "" });
      void loadNotifications(1, false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to load account security.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); }, [token]);

  const setPreference = async (theme: "AUTO" | "LIGHT" | "DARK") => {
    setAction("theme"); setError(""); setNotice("");
    try {
      const saved = await onTheme(theme);
      if (saved) setNotice("Theme preference saved.");
      else setError("Unable to save theme preference.");
    } catch (cause) {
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

  const revokeSession = async (session: Session) => {
    setRevokingSessionId(session.id); setPendingRevokeSessionId(null); setError(""); setNotice("");
    try {
      await apiFetch(`/security/sessions/${encodeURIComponent(session.id)}`, token, { method: "DELETE" });
      if (session.isCurrent) {
        setNotice("Current session revoked. Signing out…");
        sessionStorage.removeItem("vidora-auth");
        window.location.reload();
      } else {
        setSessions((current) => current.filter((item) => item.id !== session.id));
        setNotice("Session revoked successfully.");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to revoke session.");
    } finally {
      setRevokingSessionId(null);
    }
  };

  const revokeOtherSessions = async () => {
    setRevokingOthers(true); setConfirmRevokeOthers(false); setError(""); setNotice("");
    try {
      await apiFetch("/security/sessions/others", token, { method: "DELETE" });
      setSessions((current) => current.filter((item) => item.isCurrent));
      setNotice("All other sessions have been revoked.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to revoke other sessions.");
    } finally {
      setRevokingOthers(false);
    }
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
          <div className="security-field">
            <label htmlFor="profile-avatar">Profile image URL (optional)</label>
            <input id="profile-avatar" type="url" value={profile.avatarUrl} maxLength={1000} placeholder="https://example.com/photo.jpg" aria-describedby="profile-avatar-help" onChange={(event) => setProfile({ ...profile, avatarUrl: event.target.value })} />
            <small className="field-help" id="profile-avatar-help">Paste a direct link to an online image. Leave blank to use your initials.</small>
          </div>
          <div className="security-field">
            <label htmlFor="profile-location">Location (optional)</label>
            <input id="profile-location" value={profile.location} maxLength={120} placeholder="City, Country" aria-describedby="profile-location-help" onChange={(event) => setProfile({ ...profile, location: event.target.value })} />
            <small className="field-help" id="profile-location-help">This appears beside your comments. Leave blank if you prefer not to share it.</small>
          </div>
        </div>
        <button className="security-primary-button" type="button" disabled={action !== null} onClick={() => void saveProfile()}>{action === "profile" ? "Saving profile…" : "Save profile"}</button>
      </section>

      <section className="security-section" aria-labelledby="security-preferences-heading">
        <h3 id="security-preferences-heading">Preferences</h3>
        <p className="muted">Theme changes save immediately. Use “Save language” to save the language preference.</p>
        <div className="security-fields">
          <div className="security-field">
            <label htmlFor="theme-preference">Theme preference</label>
            <select id="theme-preference" value={themePreference} disabled={action !== null} onChange={(event) => void setPreference(event.target.value as "AUTO" | "LIGHT" | "DARK")}>
              <option value="AUTO">Automatic (Scheduled IST)</option><option value="LIGHT">Light</option><option value="DARK">Dark</option>
            </select>
          </div>
          <div className="security-field">
            <label htmlFor="preferred-language">Preferred language for comment translation</label>
            <select id="preferred-language" value={preferredLanguage} onChange={(event) => setPreferredLanguage(event.target.value)}>
              {commentTranslationLanguages.map(({ code, label }) => <option key={code} value={code}>{label}</option>)}
            </select>
            <small className="field-help">Used as the default language when you translate comments.</small>
          </div>
        </div>
        <button className="security-primary-button" type="button" disabled={action !== null} onClick={() => void saveLanguage()}>{action === "language" ? "Saving language…" : "Save language"}</button>
      </section>

      <section className="security-section" aria-labelledby="change-password-heading">
        <h3 id="change-password-heading">Change password</h3>
        <p className="muted">
          Changing your password immediately signs out all other active devices. Your current device will remain logged in.
        </p>

        {passwordError && <p className="form-error" role="alert">{passwordError}</p>}
        {passwordNotice && <p className="form-success" role="status">{passwordNotice}</p>}

        <form onSubmit={(e) => void handleChangePassword(e)} className="security-fields">
          <div className="security-field">
            <label htmlFor="current-password">Current password</label>
            <div className="password-input-wrapper">
              <input
                id="current-password"
                type={showCurrentPassword ? "text" : "password"}
                autoComplete="current-password"
                value={currentPassword}
                onChange={(event) => setCurrentPassword(event.target.value)}
                disabled={isChangingPassword}
                required
              />
              <button
                type="button"
                className="password-toggle-btn"
                onClick={() => setShowCurrentPassword(!showCurrentPassword)}
                aria-label={showCurrentPassword ? "Hide current password" : "Show current password"}
              >
                {showCurrentPassword ? "Hide" : "Show"}
              </button>
            </div>
          </div>

          <div className="security-field">
            <label htmlFor="new-password">New password</label>
            <div className="password-input-wrapper">
              <input
                id="new-password"
                type={showNewPassword ? "text" : "password"}
                autoComplete="new-password"
                value={newPassword}
                onChange={(event) => setNewPassword(event.target.value)}
                disabled={isChangingPassword}
                required
              />
              <button
                type="button"
                className="password-toggle-btn"
                onClick={() => setShowNewPassword(!showNewPassword)}
                aria-label={showNewPassword ? "Hide new password" : "Show new password"}
              >
                {showNewPassword ? "Hide" : "Show"}
              </button>
            </div>
          </div>

          <div className="password-strength-checklist" aria-label="Password requirements">
            <span className={passwordCriteria.minLength ? "valid" : "invalid"}>
              {passwordCriteria.minLength ? "✓" : "○"} At least 12 characters
            </span>
            <span className={passwordCriteria.hasUpper ? "valid" : "invalid"}>
              {passwordCriteria.hasUpper ? "✓" : "○"} One uppercase letter
            </span>
            <span className={passwordCriteria.hasLower ? "valid" : "invalid"}>
              {passwordCriteria.hasLower ? "✓" : "○"} One lowercase letter
            </span>
            <span className={passwordCriteria.hasNumber ? "valid" : "invalid"}>
              {passwordCriteria.hasNumber ? "✓" : "○"} One number
            </span>
            <span className={passwordCriteria.hasSpecial ? "valid" : "invalid"}>
              {passwordCriteria.hasSpecial ? "✓" : "○"} One special character
            </span>
          </div>

          <div className="security-field">
            <label htmlFor="confirm-password">Confirm new password</label>
            <div className="password-input-wrapper">
              <input
                id="confirm-password"
                type={showConfirmPassword ? "text" : "password"}
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(event) => setConfirmPassword(event.target.value)}
                disabled={isChangingPassword}
                required
              />
              <button
                type="button"
                className="password-toggle-btn"
                onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                aria-label={showConfirmPassword ? "Hide confirm password" : "Show confirm password"}
              >
                {showConfirmPassword ? "Hide" : "Show"}
              </button>
            </div>
            {confirmPassword.length > 0 && (
              <small className={passwordCriteria.matches ? "text-valid" : "text-invalid"}>
                {passwordCriteria.matches ? "✓ Passwords match" : "✕ Passwords do not match"}
              </small>
            )}
          </div>

          <button
            type="submit"
            disabled={isChangingPassword || !currentPassword || !isPasswordValid || newPassword !== confirmPassword}
          >
            {isChangingPassword ? "Changing password…" : "Update password"}
          </button>
        </form>
      </section>

      <section className="security-section" aria-labelledby="security-notifications-heading">
        <div className="security-section-header">
          <div className="section-title-wrapper">
            <h3 id="security-notifications-heading">Security notifications</h3>
            {unreadCount > 0 ? (
              <span className="badge badge-unread" aria-label={`${unreadCount} unread security notifications`}>
                {unreadCount} unread
              </span>
            ) : (
              <span className="badge badge-all-read">All read</span>
            )}
          </div>
          <div className="section-header-actions">
            <button
              type="button"
              disabled={unreadCount === 0 || markingAllNotifications}
              onClick={() => void handleMarkAllAsRead()}
            >
              {markingAllNotifications ? "Marking all read…" : "Mark all as read"}
            </button>
          </div>
        </div>

        <div className="notifications-filter-bar">
          <label className="filter-checkbox-label">
            <input
              type="checkbox"
              checked={unreadOnlyFilter}
              onChange={(e) => {
                const next = e.target.checked;
                setUnreadOnlyFilter(next);
                void loadNotifications(1, next);
              }}
            />
            Show unread only
          </label>
        </div>

        {loadingNotifications ? (
          <p role="status" className="muted">Loading security notifications…</p>
        ) : notifications.length === 0 ? (
          <p className="muted">No security notifications recorded.</p>
        ) : (
          <div className="security-list notifications-list">
            {notifications.map((notification) => (
              <article
                className={`security-record notification-record ${notification.read ? "read" : "unread"}`}
                key={notification.id}
              >
                <div className="notification-content">
                  <div className="notification-title-row">
                    <span className={`status-dot ${notification.read ? "dot-read" : "dot-unread"}`} aria-hidden="true" />
                    <strong>{notification.title}</strong>
                    <span className="notification-type-tag">{notification.type}</span>
                  </div>
                  <p className="notification-message">{notification.message}</p>
                  <small className="notification-meta muted">
                    <span>{formatISTDateTime(notification.createdAt)}</span>
                    {notification.ipAddress && <span> · IP: {notification.ipAddress}</span>}
                    {(notification.city || notification.state || notification.country) && <span> · {formatLocationParts(notification.city, notification.state, notification.country)}</span>}
                    {notification.browser && <span> · {notification.browser} / {notification.operatingSystem ?? "OS"}</span>}
                  </small>
                </div>
                {!notification.read && (
                  <button
                    type="button"
                    className="btn-mark-read"
                    disabled={markingNotificationId === notification.id}
                    onClick={() => void handleMarkAsRead(notification.id)}
                  >
                    {markingNotificationId === notification.id ? "Marking…" : "Mark read"}
                  </button>
                )}
              </article>
            ))}
          </div>
        )}

        {notificationTotalPages > 1 && (
          <div className="pagination-bar" aria-label="Notification pagination">
            <button
              type="button"
              disabled={notificationPage <= 1 || loadingNotifications}
              onClick={() => void loadNotifications(notificationPage - 1, unreadOnlyFilter)}
            >
              Previous
            </button>
            <span className="pagination-info">
              Page {notificationPage} of {notificationTotalPages}
            </span>
            <button
              type="button"
              disabled={notificationPage >= notificationTotalPages || loadingNotifications}
              onClick={() => void loadNotifications(notificationPage + 1, unreadOnlyFilter)}
            >
              Next
            </button>
          </div>
        )}
      </section>

      <section className="security-section" aria-labelledby="trusted-devices-heading">
        <h3 id="trusted-devices-heading">Trusted devices</h3>
        <p className="muted">Browser and network details can change and are used as verification signals, not proof of identity. Revoking a device requires email verification at its next sign-in; it does not sign out an existing session.</p>
        {devices.length === 0 ? <p className="muted">No trusted devices are currently recorded.</p> : <div className="security-list">{devices.map((device) => <article className="security-record" key={device.id}>
          <span>{device.browser ?? "Unknown browser"} · {device.operatingSystem ?? "Unknown OS"} · {device.deviceModel ?? device.deviceType ?? "Device"} · {device.ipAddress ?? "IP unavailable"} · trusted until {formatISTDateTime(device.trustedUntil)}</span>
          <button type="button" disabled={revokingDeviceId !== null} onClick={() => void revoke(device)}>{revokingDeviceId === device.id ? "Revoking…" : "Revoke"}</button>
        </article>)}</div>}
      </section>

      <section className="security-section" aria-labelledby="login-history-heading">
        <h3 id="login-history-heading">Login history</h3>
        {history.length === 0 ? <p className="muted">No login activity is available.</p> : <div className="security-list">{history.map((record) => <article className="security-record" key={record.id}>
          <span>{formatISTDateTime(record.createdAt)} · {record.event || "LOGIN_EVENT"} · {record.browser ?? "Unknown browser"} / {record.operatingSystem ?? "Unknown OS"} / {record.deviceModel ?? record.deviceType ?? "Device"} · {record.ipAddress ?? "IP unavailable"} · {formatLocationParts(record.city, record.state, record.country)}</span>
          <strong>{record.successful ? "Successful login" : /FAILED|INVALID|MISMATCH|DELIVERY_FAILED/u.test(record.event) ? "Failed or blocked" : "Verification required"}</strong>
        </article>)}</div>}
      </section>
      <section className="security-section" aria-labelledby="active-sessions-heading">
        <div className="security-section-header">
          <h3 id="active-sessions-heading">Active sessions</h3>
          {sessions.some((s) => !s.isCurrent) && (
            confirmRevokeOthers ? (
              <div className="security-confirm-actions" style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                <button
                  type="button"
                  disabled={revokingOthers || revokingSessionId !== null}
                  onClick={() => void revokeOtherSessions()}
                >
                  {revokingOthers ? "Revoking others…" : "Confirm revoke others"}
                </button>
                <button
                  type="button"
                  disabled={revokingOthers}
                  onClick={() => setConfirmRevokeOthers(false)}
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={revokingOthers || revokingSessionId !== null}
                onClick={() => { setPendingRevokeSessionId(null); setConfirmRevokeOthers(true); }}
              >
                {revokingOthers ? "Revoking others…" : "Revoke other sessions"}
              </button>
            )
          )}
        </div>
        <p className="muted">Active sessions maintain access until expired or revoked. Revoking a session takes effect immediately on protected requests.</p>
        {sessions.length === 0 ? <p className="muted">No active sessions are currently recorded.</p> : <div className="security-list">{sessions.map((session) => <article className="security-record" key={session.id}>
          <span>
            <strong>{session.browser ?? "Unknown browser"} · {session.operatingSystem ?? "Unknown OS"} · {session.deviceModel ?? session.deviceType ?? "Device"}</strong>
            {session.isCurrent && <span className="session-badge-current">Current session</span>}
            <br />
            IP: {session.ipAddress ?? "IP unavailable"} · Location: {formatLocationParts(session.city, session.region, session.country)}
            <br />
            <small className="muted">Started: {formatISTDateTime(session.createdAt)} · Last active: {formatISTDateTime(session.lastSeenAt)} · Expires: {formatISTDateTime(session.expiresAt)}</small>
          </span>
          {pendingRevokeSessionId === session.id ? (
            <div className="security-confirm-actions" style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
              <button type="button" disabled={revokingSessionId !== null || revokingOthers} onClick={() => void revokeSession(session)}>
                {revokingSessionId === session.id ? "Revoking…" : session.isCurrent ? "Confirm sign out" : "Confirm revoke"}
              </button>
              <button type="button" disabled={revokingSessionId !== null} onClick={() => setPendingRevokeSessionId(null)}>
                Cancel
              </button>
            </div>
          ) : (
            <button type="button" disabled={revokingSessionId !== null || revokingOthers} onClick={() => { setConfirmRevokeOthers(false); setPendingRevokeSessionId(session.id); }}>
              {revokingSessionId === session.id ? "Revoking…" : session.isCurrent ? "Sign out" : "Revoke"}
            </button>
          )}
        </article>)}</div>}
      </section>
    </>}
  </section>;
}
