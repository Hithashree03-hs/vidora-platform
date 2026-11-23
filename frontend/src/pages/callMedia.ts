export function getMediaAccessError(cause: unknown): string {
  const name = cause && typeof cause === "object" && "name" in cause ? String(cause.name) : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "Camera or microphone access was blocked. Allow both permissions in your browser and try again.";
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return "No camera or microphone was found. Connect a device and try again.";
  }
  if (name === "NotReadableError" || name === "TrackStartError") {
    return "The camera or microphone is busy or unavailable. Close other apps using it and try again.";
  }
  if (name === "OverconstrainedError" || name === "ConstraintNotSatisfiedError") {
    return "The selected camera does not support the requested settings.";
  }
  return cause instanceof Error ? cause.message : "Could not access the camera or microphone.";
}

export async function attachVideoStream(
  element: HTMLVideoElement | null,
  stream: MediaStream | null,
): Promise<boolean> {
  if (!element) return false;
  element.srcObject = stream;
  if (!stream) return true;
  try {
    await element.play();
    return true;
  } catch {
    return false;
  }
}

export function stopMediaStream(stream: MediaStream | null): void {
  stream?.getTracks().forEach((track) => track.stop());
}

export function getLocalTrackEnabled(
  stream: MediaStream | null,
  kind: "audio" | "video",
): boolean | null {
  const track = stream?.getTracks().find((candidate) => candidate.kind === kind && candidate.readyState === "live");
  return track ? track.enabled : null;
}

export function setLocalTrackEnabled(
  stream: MediaStream | null,
  kind: "audio" | "video",
  enabled: boolean,
): boolean {
  const track = stream?.getTracks().find((candidate) => candidate.kind === kind && candidate.readyState === "live");
  if (!track) return false;
  track.enabled = enabled;
  return true;
}
