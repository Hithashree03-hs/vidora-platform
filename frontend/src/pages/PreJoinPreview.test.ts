import { describe, expect, it } from "vitest";
import React from "react";
import { renderToString } from "react-dom/server";
import { PreJoinPreview } from "./PreJoinPreview";

describe("PreJoinPreview", () => {
  it("renders prejoin preview screen with user name and meeting code", () => {
    const html = renderToString(
      React.createElement(PreJoinPreview, {
        userName: "John Smith",
        meetingCode: "ABC-123",
        onJoin: () => {},
        onCancel: () => {},
      })
    );

    expect(html).toContain("Ready to join?");
    expect(html).toContain("ABC-123");
    expect(html).toContain("John Smith");
    expect(html).toContain("Join Now");
    expect(html).toContain("Cancel");
  });

  it("shows Start Meeting button when isStarting is true", () => {
    const html = renderToString(
      React.createElement(PreJoinPreview, {
        userName: "John Smith",
        meetingCode: "",
        isStarting: true,
        onJoin: () => {},
        onCancel: () => {},
      })
    );

    expect(html).toContain("Starting a new meeting");
    expect(html).toContain("Start Meeting");
  });

  it("renders camera and microphone device select elements", () => {
    const html = renderToString(
      React.createElement(PreJoinPreview, {
        userName: "Alice",
        meetingCode: "XYZ-789",
        onJoin: () => {},
        onCancel: () => {},
      })
    );

    expect(html).toContain("prejoin-camera-select");
    expect(html).toContain("prejoin-mic-select");
    expect(html).toContain("Camera");
    expect(html).toContain("Microphone");
  });

  it("renders toggle buttons for microphone and camera", () => {
    const html = renderToString(
      React.createElement(PreJoinPreview, {
        userName: "Bob",
        meetingCode: "ROOM123",
        onJoin: () => {},
        onCancel: () => {},
      })
    );

    expect(html).toContain("Mic On");
    expect(html).toContain("Cam On");
  });
});
