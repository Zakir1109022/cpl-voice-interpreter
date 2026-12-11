import { describe, expect, it } from "vitest";
import { isBackdropClick } from "./backdrop-click";

const dialog = { id: "dialog" };
const inside = { id: "link-input" };

describe("isBackdropClick", () => {
  it("is true when the press and the click both land on the dialog itself", () => {
    expect(isBackdropClick(dialog, dialog, dialog)).toBe(true);
  });

  it("is false for a drag that starts inside the panel and ends on the backdrop", () => {
    expect(isBackdropClick(inside, dialog, dialog)).toBe(false);
  });

  it("is false for a click inside the panel", () => {
    expect(isBackdropClick(inside, inside, dialog)).toBe(false);
  });

  it("is false when no press was recorded", () => {
    expect(isBackdropClick(null, dialog, dialog)).toBe(false);
  });
});
