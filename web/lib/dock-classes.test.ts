import { describe, expect, it } from "vitest";
import { dockButtonClass } from "./dock-classes";

describe("dockButtonClass", () => {
  it("marks a live microphone as live", () => {
    expect(dockButtonClass({ on: true, mutedWhenOff: true })).toBe("dock-btn dock-btn--live");
  });

  it("marks a muted microphone as muted", () => {
    expect(dockButtonClass({ on: false, mutedWhenOff: true })).toBe("dock-btn dock-btn--muted");
  });

  it("leaves a stopped camera neutral", () => {
    expect(dockButtonClass({ on: false, mutedWhenOff: false })).toBe("dock-btn");
  });

  it("marks a running camera as live", () => {
    expect(dockButtonClass({ on: true, mutedWhenOff: false })).toBe("dock-btn dock-btn--live");
  });
});
