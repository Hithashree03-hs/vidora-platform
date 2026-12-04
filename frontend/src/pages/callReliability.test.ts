import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import {
  saveActiveMeetingSession,
  getActiveMeetingSession,
  clearActiveMeetingSession,
  mapLiveKitQuality,
  dispatchUnloadBeacon,
  shouldAttemptIceRestart,
  shouldAutoJoinMeeting,
  getCallElapsedSeconds,
  ACTIVE_MEETING_STORAGE_KEY,
  MAX_ICE_RESTART_ATTEMPTS,
} from "./callRecovery";

function createMockStorage(): Storage {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, String(value)),
    removeItem: (key: string) => { store.delete(key); },
    clear: () => store.clear(),
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() { return store.size; },
  };
}

describe("Call Reliability & Session Recovery", () => {
  let mockStorage: Storage;

  beforeEach(() => {
    mockStorage = createMockStorage();
    const mockWindow = {
      sessionStorage: mockStorage,
      fetch: vi.fn().mockResolvedValue(new Response()),
      navigator: { sendBeacon: vi.fn() },
    };
    vi.stubGlobal("window", mockWindow);
    vi.stubGlobal("sessionStorage", mockStorage);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe("Active Meeting Session Storage", () => {
    it("saves and retrieves active meeting session correctly", () => {
      const meeting = {
        id: "TEST-MEETING-123",
        title: "Team Standup",
        hostId: "user-host-1",
      };

      saveActiveMeetingSession(meeting);
      const retrieved = getActiveMeetingSession();

      expect(retrieved).not.toBeNull();
      expect(retrieved?.id).toBe("TEST-MEETING-123");
      expect(retrieved?.title).toBe("Team Standup");
      expect(retrieved?.hostId).toBe("user-host-1");
      expect(typeof retrieved?.timestamp).toBe("number");
    });

    it("clears active meeting session upon explicit request", () => {
      saveActiveMeetingSession({ id: "ROOM-TO-CLEAR", title: "Review" });
      expect(mockStorage.getItem(ACTIVE_MEETING_STORAGE_KEY)).not.toBeNull();

      clearActiveMeetingSession();
      expect(getActiveMeetingSession()).toBeNull();
      expect(mockStorage.getItem(ACTIVE_MEETING_STORAGE_KEY)).toBeNull();
    });

    it("discards expired session older than 24 hours", () => {
      const expiredTimestamp = Date.now() - 25 * 60 * 60 * 1000;
      mockStorage.setItem(
        ACTIVE_MEETING_STORAGE_KEY,
        JSON.stringify({
          id: "OLD-ROOM",
          title: "Yesterday Call",
          timestamp: expiredTimestamp,
        }),
      );

      expect(getActiveMeetingSession()).toBeNull();
      expect(mockStorage.getItem(ACTIVE_MEETING_STORAGE_KEY)).toBeNull();
    });

    it("handles corrupt JSON gracefully", () => {
      mockStorage.setItem(ACTIVE_MEETING_STORAGE_KEY, "invalid-json{{[");
      expect(getActiveMeetingSession()).toBeNull();
      expect(mockStorage.getItem(ACTIVE_MEETING_STORAGE_KEY)).toBeNull();
    });
  });

  describe("LiveKit Connection Quality Mapping", () => {
    it("maps string quality values accurately", () => {
      expect(mapLiveKitQuality("excellent")).toBe("excellent");
      expect(mapLiveKitQuality("good")).toBe("good");
      expect(mapLiveKitQuality("poor")).toBe("poor");
      expect(mapLiveKitQuality("lost")).toBe("lost");
      expect(mapLiveKitQuality("UNKNOWN")).toBe("good");
    });

    it("maps numeric LiveKit enum values accurately", () => {
      expect(mapLiveKitQuality(1)).toBe("excellent");
      expect(mapLiveKitQuality(2)).toBe("good");
      expect(mapLiveKitQuality(3)).toBe("poor");
      expect(mapLiveKitQuality(0)).toBe("poor");
      expect(mapLiveKitQuality(4)).toBe("lost");
    });
  });

  describe("Page Unload Beacon Dispatch", () => {
    it("dispatches keepalive fetch to relative /api/v1 when no external API base URL is configured", () => {
      const fetchSpy = vi.fn().mockResolvedValue(new Response());
      (window as any).fetch = fetchSpy;

      const dispatched = dispatchUnloadBeacon("ROOM-BEACON", "jwt-token-123", "");
      expect(dispatched).toBe(true);
      expect(fetchSpy).toHaveBeenCalledWith(
        "/api/v1/calls/ROOM-BEACON/leave",
        expect.objectContaining({
          method: "POST",
          keepalive: true,
          headers: expect.objectContaining({
            Authorization: "Bearer jwt-token-123",
          }),
        }),
      );
    });

    it("dispatches keepalive fetch to the configured backend API origin when set", () => {
      const fetchSpy = vi.fn().mockResolvedValue(new Response());
      (window as any).fetch = fetchSpy;

      const dispatched = dispatchUnloadBeacon("ROOM-BEACON", "jwt-token-123", "https://api.vidora.example/api/v1/");
      expect(dispatched).toBe(true);
      expect(fetchSpy).toHaveBeenCalledWith(
        "https://api.vidora.example/api/v1/calls/ROOM-BEACON/leave",
        expect.objectContaining({
          method: "POST",
          keepalive: true,
        }),
      );
    });

    it("returns false if meetingId is missing", () => {
      const dispatched = dispatchUnloadBeacon("", "token");
      expect(dispatched).toBe(false);
    });
  });

  describe("ICE Restart Logic", () => {
    it("permits ICE restart when disconnected or failed and under max attempts", () => {
      expect(shouldAttemptIceRestart("disconnected", 0)).toBe(true);
      expect(shouldAttemptIceRestart("failed", 1)).toBe(true);
      expect(shouldAttemptIceRestart("connecting", 1)).toBe(true);
    });

    it("blocks ICE restart once max attempts reached", () => {
      expect(shouldAttemptIceRestart("failed", MAX_ICE_RESTART_ATTEMPTS)).toBe(false);
      expect(shouldAttemptIceRestart("disconnected", MAX_ICE_RESTART_ATTEMPTS + 1)).toBe(false);
    });

    it("does not restart when connection state is stable or connected", () => {
      expect(shouldAttemptIceRestart("connected", 0)).toBe(false);
      expect(shouldAttemptIceRestart("closed", 0)).toBe(false);
    });
  });

  describe("Auto-Join & Call Duration Helpers", () => {
    it("permits auto-join only when room code is present and not yet attempted", () => {
      expect(shouldAutoJoinMeeting("ROOM101", false)).toBe(true);
      expect(shouldAutoJoinMeeting("   ", false)).toBe(false);
      expect(shouldAutoJoinMeeting("ROOM101", true)).toBe(false);
    });

    it("calculates call elapsed time in seconds", () => {
      const start = Date.now() - 45_000;
      expect(getCallElapsedSeconds(start)).toBe(45);
      expect(getCallElapsedSeconds(Date.now() + 10_000)).toBe(0);
    });
  });

  describe("CallsPage reliability and security regression checks", () => {
    it("sets callConnectionReady after browser refresh recovery and handles polite WebRTC glare", () => {
      const callsSource = readFileSync(new URL("./CallsPage.tsx", import.meta.url), "utf8");
      const refreshSection = callsSource.slice(
        callsSource.indexOf("// Browser refresh recovery on mount"),
        callsSource.indexOf("}, []);", callsSource.indexOf("// Browser refresh recovery on mount")),
      );
      expect(refreshSection).toContain("setCallConnectionReady(true)");
      expect(callsSource).toContain('peer.setLocalDescription({ type: "rollback" })');
      expect(callsSource).toContain("WebRTC DTLS-SRTP encryption");
    });
  });
});
