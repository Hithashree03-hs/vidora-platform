/**
 * Device enumeration, selection, and media constraints for Video Calls
 */

export type MediaDeviceOption = {
  deviceId: string;
  label: string;
  groupId?: string;
};

export type AvailableDevices = {
  audioInputs: MediaDeviceOption[];
  videoInputs: MediaDeviceOption[];
  audioOutputs: MediaDeviceOption[];
};

export async function enumerateCallDevices(): Promise<AvailableDevices> {
  if (!navigator.mediaDevices?.enumerateDevices) {
    return { audioInputs: [], videoInputs: [], audioOutputs: [] };
  }

  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    let audioInputCount = 0;
    let videoInputCount = 0;
    let audioOutputCount = 0;

    const audioInputs: MediaDeviceOption[] = [];
    const videoInputs: MediaDeviceOption[] = [];
    const audioOutputs: MediaDeviceOption[] = [];

    for (const device of devices) {
      if (device.kind === "audioinput") {
        audioInputCount++;
        audioInputs.push({
          deviceId: device.deviceId,
          label: device.label || `Microphone ${audioInputCount}`,
          groupId: device.groupId,
        });
      } else if (device.kind === "videoinput") {
        videoInputCount++;
        videoInputs.push({
          deviceId: device.deviceId,
          label: device.label || `Camera ${videoInputCount}`,
          groupId: device.groupId,
        });
      } else if (device.kind === "audiooutput") {
        audioOutputCount++;
        audioOutputs.push({
          deviceId: device.deviceId,
          label: device.label || `Speaker ${audioOutputCount}`,
          groupId: device.groupId,
        });
      }
    }

    return { audioInputs, videoInputs, audioOutputs };
  } catch {
    return { audioInputs: [], videoInputs: [], audioOutputs: [] };
  }
}

export function buildMediaConstraints(options: {
  videoDeviceId?: string;
  audioDeviceId?: string;
  videoEnabled?: boolean;
  audioEnabled?: boolean;
  facingMode?: "user" | "environment";
}): MediaStreamConstraints {
  const videoConstraints: MediaTrackConstraints | boolean = options.videoEnabled === false
    ? false
    : options.videoDeviceId
      ? { deviceId: { exact: options.videoDeviceId } }
      : options.facingMode
        ? { facingMode: { ideal: options.facingMode } }
        : true;

  const audioConstraints: MediaTrackConstraints | boolean = options.audioEnabled === false
    ? false
    : options.audioDeviceId
      ? { deviceId: { exact: options.audioDeviceId } }
      : true;

  return {
    video: videoConstraints,
    audio: audioConstraints,
  };
}

export async function requestPreviewStream(options: {
  videoDeviceId?: string;
  audioDeviceId?: string;
  videoEnabled?: boolean;
  audioEnabled?: boolean;
}): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("Camera and microphone access is not supported by this browser.");
  }

  // If both are disabled, return an empty stream
  if (options.videoEnabled === false && options.audioEnabled === false) {
    return typeof MediaStream !== "undefined"
      ? new MediaStream()
      : ({ getTracks: () => [] } as unknown as MediaStream);
  }

  // Request media according to preferences
  const constraints: MediaStreamConstraints = {
    video: options.videoEnabled !== false
      ? (options.videoDeviceId ? { deviceId: { exact: options.videoDeviceId } } : true)
      : false,
    audio: options.audioEnabled !== false
      ? (options.audioDeviceId ? { deviceId: { exact: options.audioDeviceId } } : true)
      : false,
  };

  return navigator.mediaDevices.getUserMedia(constraints);
}

export function calculateGridColumns(participantCount: number): number {
  if (participantCount <= 1) return 1;
  if (participantCount === 2) return 2;
  if (participantCount <= 4) return 2;
  if (participantCount <= 9) return 3;
  return 4;
}

export function getParticipantInitials(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "P";
  const parts = trimmed.split(/\s+/u);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}
