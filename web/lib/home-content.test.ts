import { describe, expect, it } from "vitest";
import { CLOSING, FEATURES, HERO, STEPS } from "./home-content";

describe("home content", () => {
  it("has the four unique features in order", () => {
    expect(FEATURES.map((f) => f.id)).toEqual(["simultaneous", "interpretation-only", "invisible", "signed-link"]);
  });

  it("has the four meeting steps in order", () => {
    expect(STEPS.map((s) => s.title)).toEqual(["Create", "Share link", "Clients join", "Talk"]);
  });

  it("uses the agreed hero copy", () => {
    expect(HERO.title).toBe("Live interpretation for client meetings");
    expect(HERO.subtitle).toBe("Everyone speaks their language. Everyone hears theirs.");
  });

  it("uses the agreed closing title", () => {
    expect(CLOSING.title).toBe("Ready for today's meeting?");
  });

  it("has no empty copy", () => {
    const strings = [...FEATURES, ...STEPS].flatMap((item) => [item.title, item.body]);
    for (const text of strings) expect(text.trim().length).toBeGreaterThan(0);
  });
});
