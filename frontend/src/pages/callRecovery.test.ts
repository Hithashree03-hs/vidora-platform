import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  claimP2PCameraRecoveryAttempt,
  createAndSendOffer,
  getCallElapsedSeconds,
  MAX_ICE_RESTART_ATTEMPTS,
  resetP2PCameraRecoveryAttempt,
  shouldAttemptIceRestart,
  shouldAutoJoinMeeting,
} from "./callRecovery";

const callsPageSource = readFileSync(new URL("./CallsPage.tsx", import.meta.url), "utf8");
const callRecoverySource = readFileSync(new URL("./callRecovery.ts", import.meta.url), "utf8");

function mockPeer(overrides: Partial<RTCPeerConnection> = {}) {
  const peer = {
    signalingState: "stable",
    connectionState: "new",
    localDescription: { type: "offer", sdp: "offer-sdp" } as RTCSessionDescription,
    restartIce: vi.fn(),
    createOffer: vi.fn().mockResolvedValue({ type: "offer", sdp: "offer-sdp" }),
    setLocalDescription: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
  return peer as unknown as RTCPeerConnection;
}

describe("call refresh recovery", () => {
  it("automatically rejoins a meeting URL once after page refresh", () => {
    expect(shouldAutoJoinMeeting("ABC123", false)).toBe(true);
    expect(shouldAutoJoinMeeting("ABC123", true)).toBe(false);
    expect(shouldAutoJoinMeeting("  ", false)).toBe(false);
  });

  it("negotiates and sends a fresh offer when another participant rejoins", async () => {
    const peer = mockPeer();
    const sendOffer = vi.fn().mockResolvedValue(undefined);

    await expect(createAndSendOffer(peer, sendOffer)).resolves.toBe(true);
    expect(peer.createOffer).toHaveBeenCalledWith(undefined);
    expect(sendOffer).toHaveBeenCalledWith(peer.localDescription);
  });

  it("restarts ICE and reports failed recovery without throwing", async () => {
    const peer = mockPeer({ createOffer: vi.fn().mockRejectedValue(new Error("offer failed")) });
    const sendOffer = vi.fn();

    await expect(createAndSendOffer(peer, sendOffer, true)).resolves.toBe(false);
    expect(peer.restartIce).toHaveBeenCalledOnce();
    expect(sendOffer).not.toHaveBeenCalled();
  });

  it("does not start overlapping negotiation or mark a failed send as recovered", async () => {
    const unstablePeer = mockPeer({ signalingState: "have-local-offer" });
    const peer = mockPeer();

    await expect(createAndSendOffer(unstablePeer, vi.fn())).resolves.toBe(false);
    await expect(createAndSendOffer(peer, vi.fn().mockRejectedValue(new Error("signal failed")))).resolves.toBe(false);
    expect(unstablePeer.createOffer).not.toHaveBeenCalled();
  });

  it("calculates call duration from the room timestamp so refreshes retain elapsed time", () => {
    const startedAt = Date.parse("2026-10-21T10:00:00.000Z");
    const beforeRefresh = getCallElapsedSeconds(startedAt, startedAt + 125_000);
    const afterRefresh = getCallElapsedSeconds(startedAt, startedAt + 128_000);

    expect(beforeRefresh).toBe(125);
    expect(afterRefresh).toBe(128);
    expect(getCallElapsedSeconds("2026-10-21T10:00:00.000Z", startedAt + 60_000)).toBe(60);
    expect(getCallElapsedSeconds(startedAt + 60_000, startedAt)).toBe(0);
  });

  it("limits ICE restarts to two per disconnected recovery cycle", () => {
    expect(shouldAttemptIceRestart("connected", 0)).toBe(false);
    expect(shouldAttemptIceRestart("disconnected", 0)).toBe(true);
    expect(shouldAttemptIceRestart("failed", MAX_ICE_RESTART_ATTEMPTS - 1)).toBe(true);
    expect(shouldAttemptIceRestart("failed", MAX_ICE_RESTART_ATTEMPTS)).toBe(false);
  });

  it("allows one controlled P2P camera recovery attempt per episode", () => {
    const latch = { current: false };

    expect(claimP2PCameraRecoveryAttempt(latch)).toBe(true);
    expect(latch.current).toBe(true);
    expect(claimP2PCameraRecoveryAttempt(latch)).toBe(false);
    expect(latch.current).toBe(true);
  });

  it("resets the recovery latch at new call connection setup without stopping retained tracks", () => {
    const latch = { current: true };
    resetP2PCameraRecoveryAttempt(latch);

    expect(latch.current).toBe(false);
    expect(claimP2PCameraRecoveryAttempt(latch)).toBe(true);

    const resetStart = callRecoverySource.indexOf("export function resetP2PCameraRecoveryAttempt(");
    const resetEnd = callRecoverySource.indexOf("\n}", resetStart) + 2;
    const resetSource = callRecoverySource.slice(resetStart, resetEnd);
    expect(resetSource).toContain("latch.current = false;");
    expect(resetSource).not.toMatch(/track|stop\(/i);

    const initializeStart = callsPageSource.indexOf("const initializeCallConnection =");
    const startMeetingStart = callsPageSource.indexOf("const startMeeting =", initializeStart);
    const joinMeetingStart = callsPageSource.indexOf("const joinMeeting =", startMeetingStart);
    const initializeSource = callsPageSource.slice(initializeStart, startMeetingStart);
    const startMeetingSource = callsPageSource.slice(startMeetingStart, joinMeetingStart);
    const joinMeetingEnd = callsPageSource.indexOf("const handleSignal =", joinMeetingStart);
    const joinMeetingSource = callsPageSource.slice(joinMeetingStart, joinMeetingEnd);

    expect(initializeSource).toContain("resetP2PCameraRecoveryAttempt(p2pCameraRecoveryAttemptedRef);");
    expect(startMeetingSource).toContain("initializeCallConnection(");
    expect(joinMeetingSource).toContain("initializeCallConnection(");
    expect(callsPageSource).toContain("await initializeCallConnection(response.data.id, undefined, encryptionKey);");
  });

  it("keeps the recovery button and leave-and-rejoin guard tied to the current attempt", () => {
    const leaveStart = callsPageSource.indexOf("const leaveLocal = async");
    const recoveryStart = callsPageSource.indexOf("const rejoinAfterP2PCameraRecovery =");
    const shareFileStart = callsPageSource.indexOf("const shareFile =", recoveryStart);
    const leaveSource = callsPageSource.slice(leaveStart, recoveryStart);
    const recoverySource = callsPageSource.slice(recoveryStart, shareFileStart);

    expect(leaveSource).not.toContain("resetP2PCameraRecoveryAttempt");
    expect(recoverySource).toContain("claimP2PCameraRecoveryAttempt(p2pCameraRecoveryAttemptedRef)");
    expect(recoverySource).toContain('callProviderRef.current !== "p2p"');
    expect(recoverySource).toContain("await leaveLocalRef.current?.(true)");
    expect(recoverySource).toContain("Camera recovery is ready. Review your devices to rejoin the call.");
    expect(callsPageSource).toContain("disabled={busy || p2pCameraRecoveryAttemptedRef.current}");
    expect(callsPageSource).toContain("{p2pCameraRecoveryRequired && meeting && (");
  });
});
