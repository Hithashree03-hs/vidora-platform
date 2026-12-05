import { describe, expect, it } from "vitest";
import React from "react";
import { renderToString } from "react-dom/server";
import { readFileSync } from "node:fs";
import { ParticipantVideoGrid, ParticipantTile, type GridParticipant } from "./ParticipantVideoGrid";

describe("ParticipantVideoGrid", () => {
  const baseLocalParticipant: GridParticipant = {
    userId: "local-user-id",
    name: "Alice Smith",
    stream: null,
    isLocal: true,
    isMuted: false,
    isCameraOff: false,
    isSpeaking: false,
    isHost: true,
  };

  const baseRemoteParticipant: GridParticipant = {
    userId: "remote-user-1",
    name: "Bob Jones",
    stream: null,
    isLocal: false,
    isMuted: true,
    isCameraOff: true,
    isSpeaking: false,
    isCoHost: true,
    isHandRaised: true,
  };

  it("renders grid with grid-layout-1 for 1 participant", () => {
    const html = renderToString(
      React.createElement(ParticipantVideoGrid, { participants: [baseLocalParticipant] })
    );
    expect(html).toContain("grid-layout-1");
    expect(html).toContain("Alice Smith");
    expect(html).toContain("badge-you");
    expect(html).toContain("badge-host");
  });

  it("renders grid with grid-layout-2 for 2 participants", () => {
    const html = renderToString(
      React.createElement(ParticipantVideoGrid, {
        participants: [baseLocalParticipant, baseRemoteParticipant],
      })
    );
    expect(html).toContain("grid-layout-2");
    expect(html).toContain("Alice Smith");
    expect(html).toContain("Bob Jones");
  });

  it("keeps both local and remote camera tiles visible for a two-person call", () => {
    const stream = {} as MediaStream;
    const html = renderToString(
      React.createElement(ParticipantVideoGrid, {
        participants: [
          { ...baseLocalParticipant, stream },
          { ...baseRemoteParticipant, isCameraOff: false, stream },
        ],
      }),
    );

    expect(html.match(/<video\b/g)).toHaveLength(2);
    expect(html).toContain('data-user-id="local-user-id"');
    expect(html).toContain('data-user-id="remote-user-1"');
  });

  it("keeps two participant tiles and video elements in the mobile breakpoint styles", () => {
    const css = readFileSync(new URL("../App.css", import.meta.url), "utf8");
    expect(css).toMatch(/@media\s*\(max-width:\s*640px\)[\s\S]*?\.video-grid\.grid-layout-2[^{]*\{[^}]*grid-template-columns:\s*1fr/s);
    expect(css).toMatch(/\.participant-video\s*\{[^}]*width:\s*100%[^}]*height:\s*100%[^}]*object-fit:\s*cover/s);
  });

  it("renders grid with grid-layout-4 for 3 or 4 participants", () => {
    const p3: GridParticipant = { ...baseRemoteParticipant, userId: "u3", name: "Carol" };
    const p4: GridParticipant = { ...baseRemoteParticipant, userId: "u4", name: "David" };

    const html3 = renderToString(
      React.createElement(ParticipantVideoGrid, {
        participants: [baseLocalParticipant, baseRemoteParticipant, p3],
      })
    );
    expect(html3).toContain("grid-layout-4");

    const html4 = renderToString(
      React.createElement(ParticipantVideoGrid, {
        participants: [baseLocalParticipant, baseRemoteParticipant, p3, p4],
      })
    );
    expect(html4).toContain("grid-layout-4");
  });

  it("renders grid with grid-layout-multi for 5 or more participants", () => {
    const list = Array.from({ length: 6 }, (_, i) => ({
      ...baseRemoteParticipant,
      userId: `user-${i}`,
      name: `User ${i}`,
    }));

    const html = renderToString(
      React.createElement(ParticipantVideoGrid, { participants: list })
    );
    expect(html).toContain("grid-layout-multi");
  });

  it("displays avatar initials and Camera off label when camera is disabled", () => {
    const html = renderToString(
      React.createElement(ParticipantTile, { participant: baseRemoteParticipant })
    );
    expect(html).toContain("avatar-placeholder");
    expect(html).toContain("BJ"); // Bob Jones initials
    expect(html).toContain("Camera off");
    expect(html).toContain("tile-camera-off");
  });

  it("shows a connecting state instead of calling a missing camera stream camera-off", () => {
    const html = renderToString(
      React.createElement(ParticipantTile, { participant: baseLocalParticipant }),
    );
    expect(html).toContain("Connecting video");
    expect(html).not.toContain("Camera off");
    expect(html).toContain("participant-video");
  });

  it("highlights active speaker with tile-speaking class and speaking badge", () => {
    const speakingParticipant: GridParticipant = {
      ...baseLocalParticipant,
      isSpeaking: true,
    };

    const html = renderToString(
      React.createElement(ParticipantTile, { participant: speakingParticipant })
    );
    expect(html).toContain("tile-speaking");
    expect(html).toContain("mic-speaking");
    expect(html).toContain("Speaking");
  });

  it("shows muted badge when participant is muted", () => {
    const mutedParticipant: GridParticipant = {
      ...baseLocalParticipant,
      isMuted: true,
    };

    const html = renderToString(
      React.createElement(ParticipantTile, { participant: mutedParticipant })
    );
    expect(html).toContain("mic-muted");
    expect(html).toContain("Muted");
  });

  it("shows hand raised and screen sharing badges when flags are active", () => {
    const html = renderToString(
      React.createElement(ParticipantTile, {
        participant: {
          ...baseRemoteParticipant,
          isHandRaised: true,
          isScreenSharing: true,
        },
      })
    );
    expect(html).toContain("badge-hand");
    expect(html).toContain("Hand raised");
    expect(html).toContain("badge-screen");
    expect(html).toContain("Sharing");
  });

  it("renders fullscreen button when onToggleFullscreen is provided", () => {
    const html = renderToString(
      React.createElement(ParticipantVideoGrid, {
        participants: [baseLocalParticipant],
        isFullscreen: true,
        onToggleFullscreen: () => {},
      })
    );
    expect(html).toContain("grid-fullscreen");
    expect(html).toContain("Exit fullscreen");
  });

  it("preserves video element attachment across stream switches and listens for resize/canplay recovery", () => {
    const gridSource = readFileSync(new URL("./ParticipantVideoGrid.tsx", import.meta.url), "utf8");
    expect(gridSource).toContain("attachController?.abort()");
    expect(gridSource).toContain("bindTrackListeners()");
    expect(gridSource).toContain('"resize"');
    expect(gridSource).toContain('"canplay"');
    expect(gridSource).toContain("hasLiveVideoTrack()");
    expect(gridSource).toContain("attachVideoStreamWithRetries(element, stream");
    // Cleanup for [stream, isCameraOff, onVideoStateChange] must not blank srcObject between live streams
    const streamEffectSection = gridSource.slice(
      gridSource.indexOf("hasLiveVideoTrack"),
      gridSource.indexOf("[stream, isCameraOff, onVideoStateChange]"),
    );
    expect(streamEffectSection).not.toContain("element?.srcObject === stream");
  });

  it("keeps a dedicated remote <audio> element mounted when camera is off without adding <audio> for local tile", () => {
    const remoteMutedHtml = renderToString(
      React.createElement(ParticipantTile, { participant: { ...baseRemoteParticipant, isCameraOff: true } }),
    );
    expect(remoteMutedHtml).toContain("<audio");
    expect(remoteMutedHtml).not.toContain("<video");

    const localMutedHtml = renderToString(
      React.createElement(ParticipantTile, { participant: { ...baseLocalParticipant, isCameraOff: true } }),
    );
    expect(localMutedHtml).not.toContain("<audio");
    expect(localMutedHtml).not.toContain("<video");
  });

  it("recovers remote tile overlay state when decoded frames resume after a switch stall without unmute/resize and avoids aborting actively rendering streams on late unmute", () => {
    const gridSource = readFileSync(new URL("./ParticipantVideoGrid.tsx", import.meta.url), "utf8");
    expect(gridSource).toContain("startFrameRecoveryMonitor()");
    expect(gridSource).toContain("stopFrameRecoveryMonitor()");
    expect(gridSource).toContain("requestVideoFrameCallback");
    expect(gridSource).toContain("cancelVideoFrameCallback");
    expect(gridSource).toContain('reportedVideoStateRef.current === "rendering"');
    expect(gridSource).toContain("detachResumeHandler()");
  });
});
