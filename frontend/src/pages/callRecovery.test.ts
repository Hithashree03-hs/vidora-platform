import { describe, expect, it, vi } from "vitest";
import { createAndSendOffer, getCallElapsedSeconds, MAX_ICE_RESTART_ATTEMPTS, shouldAttemptIceRestart, shouldAutoJoinMeeting } from "./callRecovery";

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
});
