import { describe, expect, it } from "vitest";
import { isParticipantFeatureBlocked } from "./callPermissions";

describe("call room restrictions", () => {
  it("blocks participants while a room restriction is active", () => {
    expect(isParticipantFeatureBlocked(true, false)).toBe(true);
  });

  it("keeps chat and sharing available when restrictions are lifted", () => {
    expect(isParticipantFeatureBlocked(false, false)).toBe(false);
  });

  it("allows the host and co-host through participant restrictions", () => {
    expect(isParticipantFeatureBlocked(true, true)).toBe(false);
  });
});
