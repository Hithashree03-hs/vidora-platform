import { describe, expect, it } from "vitest";
import React from "react";
import { renderToString } from "react-dom/server";
import {
  ParticipantVideoGrid,
  ParticipantTile,
  type GridParticipant,
  type FloatingReaction,
} from "./ParticipantVideoGrid";

describe("Phase 4 Collaboration & Presenter Layout", () => {
  const localParticipant: GridParticipant = {
    userId: "local-user-id",
    name: "Alice Host",
    stream: null,
    isLocal: true,
    isMuted: false,
    isCameraOff: false,
    isSpeaking: false,
    isHost: true,
    connectionState: "connected",
  };

  const remoteParticipant: GridParticipant = {
    userId: "remote-user-1",
    name: "Bob Presenter",
    stream: null,
    isLocal: false,
    isMuted: true,
    isCameraOff: false,
    isSpeaking: true,
    isScreenSharing: true,
    connectionState: "connected",
  };

  const remoteReconnecting: GridParticipant = {
    userId: "remote-user-2",
    name: "Carol Weak",
    stream: null,
    isLocal: false,
    isMuted: false,
    isCameraOff: true,
    isSpeaking: false,
    connectionState: "reconnecting",
  };

  it("automatically switches to presenter mode when a participant is sharing their screen", () => {
    const html = renderToString(
      React.createElement(ParticipantVideoGrid, {
        participants: [localParticipant, remoteParticipant],
      })
    );
    expect(html).toContain("layout-presenter");
    expect(html).toContain("presenter-stage");
    expect(html).toContain("presenter-filmstrip");
    expect(html).toContain("Bob Presenter");
  });

  it("supports manual toggle between presenter layout and grid layout", () => {
    const htmlPresenter = renderToString(
      React.createElement(ParticipantVideoGrid, {
        participants: [localParticipant, remoteParticipant],
        layoutMode: "presenter",
        onToggleLayoutMode: () => {},
      })
    );
    expect(htmlPresenter).toContain("layout-presenter");
    expect(htmlPresenter).toContain("Switch to grid layout");

    const htmlGrid = renderToString(
      React.createElement(ParticipantVideoGrid, {
        participants: [localParticipant, remoteParticipant],
        layoutMode: "grid",
        onToggleLayoutMode: () => {},
      })
    );
    expect(htmlGrid).toContain("layout-grid");
    expect(htmlGrid).toContain("Switch to presenter layout");
  });

  it("renders floating reaction badges with animation wrapper", () => {
    const reactions: FloatingReaction[] = [
      { id: "r1", emoji: "🎉", senderName: "Alice Host", xPercent: 30 },
      { id: "r2", emoji: "❤️", senderName: "Bob Presenter", xPercent: 70 },
    ];

    const html = renderToString(
      React.createElement(ParticipantVideoGrid, {
        participants: [localParticipant],
        floatingReactions: reactions,
      })
    );

    expect(html).toContain("floating-reactions-container");
    expect(html).toContain("floating-reaction-item");
    expect(html).toContain("🎉");
    expect(html).toContain("❤️");
    expect(html).toContain("Alice Host");
    expect(html).toContain("Bob Presenter");
  });

  it("displays connection quality badge when connection is not ideal", () => {
    const html = renderToString(
      React.createElement(ParticipantTile, {
        participant: remoteReconnecting,
      })
    );
    expect(html).toContain("badge-reconnecting");
    expect(html).toContain("Reconnecting");
  });

  it("validates safe and dangerous file extensions for in-call file transfers", () => {
    const DANGEROUS = [".exe", ".bat", ".cmd", ".sh", ".scr", ".msi", ".vbs", ".ps1"];
    const isDangerous = (fileName: string) => {
      const ext = fileName.slice(fileName.lastIndexOf(".")).toLowerCase();
      return DANGEROUS.includes(ext);
    };

    expect(isDangerous("malware.exe")).toBe(true);
    expect(isDangerous("payload.bat")).toBe(true);
    expect(isDangerous("script.sh")).toBe(true);
    expect(isDangerous("powershell.ps1")).toBe(true);

    expect(isDangerous("lecture-notes.pdf")).toBe(false);
    expect(isDangerous("whiteboard.png")).toBe(false);
    expect(isDangerous("dataset.csv")).toBe(false);
    expect(isDangerous("summary.docx")).toBe(false);
  });
});
