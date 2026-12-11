import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { contrastRatio } from "./contrast";
import { readRootTokens } from "./css-tokens";

const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
const tokens = readRootTokens(css);

const TOKEN_NAMES = [
  "bg", "surface", "surface-2", "border", "border-strong", "text", "muted", "faint",
  "accent", "accent-hover", "accent-soft", "success", "success-soft", "warning", "warning-soft",
  "danger", "danger-soft", "speaking", "video-bg",
  "lang-en", "lang-en-text", "lang-en-soft", "lang-bn", "lang-bn-text", "lang-bn-soft",
  "lang-ja", "lang-ja-text", "lang-ja-soft", "radius", "radius-sm", "shadow", "focus",
];

/** A token name resolves to its value; a literal hex passes through. */
function colour(nameOrHex: string): string {
  if (nameOrHex.startsWith("#")) return nameOrHex;
  const value = tokens[`--interp-${nameOrHex}`];
  if (!value) throw new Error(`Missing token --interp-${nameOrHex}`);
  return value;
}

describe("Daylight tokens", () => {
  it("declares a light colour scheme in :root", () => {
    expect(/:root\s*\{[^}]*color-scheme:\s*light/.test(css)).toBe(true);
  });

  it.each(TOKEN_NAMES)("declares --interp-%s", (name) => {
    expect(tokens[`--interp-${name}`]).toBeTruthy();
  });

  it.each([
    ["text", "surface", 4.5],
    ["text", "bg", 4.5],
    ["muted", "surface", 4.5],
    ["muted", "bg", 4.5],
    ["faint", "surface", 4.5],
    ["faint", "bg", 4.5],
    ["faint", "surface-2", 4.5],
    ["#ffffff", "accent", 4.5],
    ["#ffffff", "accent-hover", 4.5],
    ["#ffffff", "success", 4.5],
    ["accent", "accent-soft", 4.5],
    ["success", "success-soft", 4.5],
    ["warning", "warning-soft", 4.5],
    ["danger", "danger-soft", 4.5],
    ["lang-en-text", "lang-en-soft", 4.5],
    ["lang-bn-text", "lang-bn-soft", 4.5],
    ["lang-ja-text", "lang-ja-soft", 4.5],
    ["#ffffff", "lang-en", 4.5],
    ["#ffffff", "lang-bn", 4.5],
    ["#ffffff", "lang-ja", 4.5],
    ["border-strong", "surface", 3],
    ["border-strong", "surface-2", 3],
    ["speaking", "surface", 3],
  ] as const)("%s on %s reaches %s:1", (fg, bg, min) => {
    expect(contrastRatio(colour(fg), colour(bg))).toBeGreaterThanOrEqual(min);
  });
});
