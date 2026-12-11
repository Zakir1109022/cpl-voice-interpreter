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
  "lang-ja", "lang-ja-text", "lang-ja-soft", "radius", "radius-sm", "shadow", "focus", "focus-ring",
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
    ["focus-ring", "surface", 3],
    ["focus-ring", "surface-2", 3],
    ["focus-ring", "bg", 3],
  ] as const)("%s on %s reaches %s:1", (fg, bg, min) => {
    expect(contrastRatio(colour(fg), colour(bg))).toBeGreaterThanOrEqual(min);
  });
});

/** The stylesheet with the :root block blanked out, keeping line numbers. */
function componentLines(): { line: number; text: string; raw: string }[] {
  const rootStart = css.search(/:root\s*\{/);
  const rootEnd = css.indexOf("}", rootStart) + 1;
  const blanked = css.slice(0, rootStart) + css.slice(rootStart, rootEnd).replace(/[^\n]/g, " ") + css.slice(rootEnd);
  const rawLines = css.split("\n");
  // Comments are removed for matching, but the raw line keeps the marker.
  const stripped = blanked.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " "));
  return stripped.split("\n").map((text, i) => ({ line: i + 1, text, raw: rawLines[i] }));
}

function ruleBlock(selector: string): string {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`No rule for ${selector}`);
  return css.slice(start, css.indexOf("}", start));
}

describe("no colour literals outside :root", () => {
  it("references tokens only, except lines marked /* on-video */", () => {
    const literal = /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/;
    const offenders = componentLines()
      .filter(({ text, raw }) => literal.test(text) && !raw.includes("/* on-video */"))
      .map(({ line, raw }) => `${line}: ${raw.trim()}`);
    expect(offenders).toEqual([]);
  });
});

describe("reduced motion", () => {
  it("lists every animated selector in the prefers-reduced-motion block", () => {
    const mediaStart = css.indexOf("@media (prefers-reduced-motion: reduce)");
    expect(mediaStart).toBeGreaterThan(-1);
    const mediaBody = css.slice(mediaStart, css.indexOf("}", css.indexOf("{", css.indexOf("{", mediaStart) + 1)));
    const mediaSelectors = mediaBody
      .slice(mediaBody.indexOf("{") + 1, mediaBody.lastIndexOf("{"))
      .split(",")
      .map((s) => s.trim());
    const outside = css.slice(0, mediaStart) + css.slice(css.indexOf("}", css.indexOf("}", mediaStart) + 1) + 1);
    const animated = [...outside.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter(([, , body]) => /(^|[;\s])animation\s*:\s*(?!none)/.test(body))
      .flatMap(([, selector]) => selector.split(",").map((s) => s.replace(/\/\*[\s\S]*?\*\//g, "").trim()));
    expect(animated.length).toBeGreaterThan(0);
    for (const selector of animated) expect(mediaSelectors).toContain(selector);
  });
});

describe("select chevron", () => {
  it("draws the chevron in the muted text colour", () => {
    const muted = tokens["--interp-muted"].replace("#", "").toLowerCase();
    expect(ruleBlock("\nselect")).toContain(`stroke='%23${muted}'`);
  });
});

describe("classes later tasks rely on", () => {
  it.each([".btn--primary", ".result-panel", ".dock-btn--muted", "[data-lk-theme]", ".create-panel", ".create-panel-head", ".create-panel-close", ".home", ".home-hero", ".feature-grid", ".pair-grid", ".step-list", ".home-closing"])("defines %s", (selector) => {
    expect(css).toMatch(new RegExp(`(^|\\n|,\\s*)${selector.replace(/[.[\]-]/g, "\\$&")}[\\s,{:.]`));
  });
});

describe("form field backgrounds", () => {
  // `.input` outranks `select`, so a `background` shorthand on the shared
  // field rules would reset the select's chevron background-image to none.
  it.each([".input,\nselect,\ntextarea {", ".input:focus-visible,\nselect:focus-visible,\ntextarea:focus-visible {"])(
    "rule %j sets background-color, not the background shorthand",
    (head) => {
      const normalised = css.replace(/\r\n/g, "\n");
      const start = normalised.indexOf(head);
      expect(start).toBeGreaterThan(-1);
      const body = normalised.slice(start, normalised.indexOf("}", start));
      expect(body).not.toMatch(/\n\s*background\s*:/);
    },
  );
});

describe("focus ring", () => {
  it("draws the --interp-focus shadow in the solid focus-ring colour", () => {
    expect(tokens["--interp-focus"]).toContain("var(--interp-focus-ring)");
  });
});

describe("select padding", () => {
  // Every select also carries .input, whose padding shorthand outranks a
  // plain `select` rule; the chevron gap must survive on select.input.
  it("keeps room for the chevron on select.input", () => {
    const normalised = css.replace(/\r\n/g, "\n");
    const start = normalised.indexOf("\nselect.input {");
    expect(start).toBeGreaterThan(-1);
    expect(normalised.slice(start, normalised.indexOf("}", start))).toMatch(/padding-right:\s*2\.2rem/);
  });
});
