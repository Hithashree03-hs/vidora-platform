import { describe, expect, it } from "vitest";
import React from "react";
import { renderToString } from "react-dom/server";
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
});
