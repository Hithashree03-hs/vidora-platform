export const MAX_ICE_RESTART_ATTEMPTS = 2;

export function shouldAutoJoinMeeting(roomCode: string, attempted: boolean): boolean {
  return Boolean(roomCode.trim()) && !attempted;
}

export function getCallElapsedSeconds(startedAt: number | string, now = Date.now()): number {
  const start = typeof startedAt === "number" ? startedAt : Date.parse(startedAt);
  if (!Number.isFinite(start) || !Number.isFinite(now) || start > now) return 0;
  return Math.floor((now - start) / 1000);
}

export function shouldAttemptIceRestart(connectionState: RTCPeerConnectionState, attempts: number): boolean {
  return (connectionState === "disconnected" || connectionState === "failed" || (connectionState === "connecting" && attempts > 0)) && attempts < MAX_ICE_RESTART_ATTEMPTS;
}

export async function createAndSendOffer(
  peer: RTCPeerConnection,
  sendOffer: (description: RTCSessionDescription) => Promise<unknown>,
  iceRestart = false,
): Promise<boolean> {
  if (peer.signalingState !== "stable" || peer.connectionState === "closed") return false;
  try {
    if (iceRestart) peer.restartIce();
    const offer = await peer.createOffer(iceRestart ? { iceRestart: true } : undefined);
    await peer.setLocalDescription(offer);
    if (!peer.localDescription) return false;
    await sendOffer(peer.localDescription);
    return true;
  } catch {
    return false;
  }
}
