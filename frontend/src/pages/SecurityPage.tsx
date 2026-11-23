/**
 * SecurityPage — wrapper around SecurityDashboard.
 *
 * App.tsx currently renders SecurityDashboard inline; this component makes the
 * security section independently testable and usable as a named page component.
 */
import SecurityDashboard from "../components/SecurityDashboard";
import type { ThemePreference } from "../services/themePreference";

export type { ThemePreference };

export interface SecurityPageProps {
  token: string;
  themePreference: ThemePreference;
  onTheme: (pref: ThemePreference) => Promise<boolean>;
  onProfile: (name: string) => void;
}

export default function SecurityPage({
  token,
  themePreference,
  onTheme,
  onProfile,
}: SecurityPageProps) {
  return (
    <section className="subpage security-page">
      <div className="eyebrow">
        <span className="live-dot" /> VIDORA WORKSPACE
      </div>
      <h1>Security and devices</h1>
      <p className="muted">
        Review login activity and trusted devices. New browsers and network
        addresses require email verification.
      </p>
      <SecurityDashboard
        token={token}
        themePreference={themePreference}
        onTheme={onTheme}
        onProfile={onProfile}
      />
    </section>
  );
}
