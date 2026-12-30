/**
 * How much the system zooms a page inside its window (docs/TRAPS.md DK-W3).
 */

import { describe, expect, test } from "bun:test";
import { pageScale } from "../src/ui/page-scale.ts";

describe("[DK-W3] a page the system zooms while its window stays in pixels", () => {
  test("the scale is what the zoom adds, not the pixels the screen has for each point", () => {
    // Window, page and pixel ratio as WebKitGTK reported them, in a window asked to be 480 px wide.
    for (const [what, outer, inner, ratio, scale] of [
      ["100%", 480, 480, 1, 1],
      ["Plasma at 150%, XWayland", 480, 320, 1.5, 1.5],
      ["Plasma at 200%, XWayland", 480, 240, 2, 2],
      ["Plasma at 300%, XWayland", 480, 160, 3, 3],
      ["Wayland at 200%", 480, 480, 2, 1],
      ["Wayland at 200%, text at 150%", 480, 320, 3, 1.5],
      ["text at 125%", 480, 384, 1.25, 1.25],
    ] as const)
      expect([what, pageScale(outer, inner, ratio)]).toEqual([what, scale]);
  });

  test("a window whose size is not known, or is on its way to another, gives no odd scale", () => {
    expect(pageScale(0, 480, 2)).toBe(1);
    expect(pageScale(480, 0, 2)).toBe(1);
    expect(pageScale(480, 480, 0)).toBe(1);
    // The window has grown to 920 px and the page has not heard of it yet.
    expect(pageScale(920, 240, 2)).toBe(2);
    expect(pageScale(481, 320, 1.5)).toBe(1.5);
  });
});
