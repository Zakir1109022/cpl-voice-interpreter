import { describe, expect, it } from "vitest";
import { isPairCode, normalizePair } from "./pairs";

describe("normalizePair", () => {
  it("canonicalizes order, case and separators", () => {
    expect(normalizePair("JA-BN")).toBe("bn-ja");
    expect(normalizePair("bn_en")).toBe("bn-en");
  });

  it("rejects a pair of one language", () => {
    expect(normalizePair("bn-bn")).toBe("");
  });

  it("rejects unknown languages", () => {
    expect(normalizePair("xx-yy")).toBe("");
  });
});

describe("isPairCode", () => {
  it("accepts only canonical codes", () => {
    expect(isPairCode("en-ja")).toBe(true);
    expect(isPairCode("ja-en")).toBe(false);
  });
});
