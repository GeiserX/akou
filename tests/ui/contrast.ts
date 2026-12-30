/**
 * The text a page really shows, measured: each run of text against the colours painted behind it,
 * layer over layer (WCAG AA, 4.5:1). `tests/themes.test.ts` checks the pairs a theme promises; this
 * finds a pair nobody listed. Text of a disabled control is left out, as WCAG does, and so is text painted in no colour at all.
 */

import type { Page } from "playwright-core";

export async function faintText(page: Page, least = 4.5): Promise<string[]> {
  return page.evaluate((min) => {
    type C = [number, number, number, number];
    const parse = (s: string): C => {
      const n = (s.match(/-?[\d.]+(?:e-?\d+)?/g) ?? []).map(Number);
      const k = s.startsWith("color(") ? 255 : 1;
      return [(n[0] ?? 0) * k, (n[1] ?? 0) * k, (n[2] ?? 0) * k, n[3] ?? 1];
    };
    const over = (a: C, b: C): C => [
      ...([0, 1, 2].map((i) => (a[i] as number) * a[3] + (b[i] as number) * (1 - a[3])) as [
        number,
        number,
        number,
      ]),
      1,
    ];
    const lum = (c: C) =>
      [0.2126, 0.7152, 0.0722].reduce((sum, w, i) => {
        const v = (c[i] as number) / 255;
        return sum + w * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      }, 0);
    const out = new Set<string>();
    const measure = (el: Element, colour: string, text: string) => {
      // Nothing is painted: the copy of the draft that only carries the underlines.
      if (parse(colour)[3] === 0) return;
      const layers: C[] = [];
      let faded = false;
      for (let e: Element | null = el; e; e = e.parentElement) {
        const s = getComputedStyle(e);
        if (Number(s.opacity) < 1) faded = true;
        layers.push(parse(s.backgroundColor));
        if (parse(s.backgroundColor)[3] === 1) break;
      }
      if (faded) return;
      const ground = layers.reduceRight((b, a) => over(a, b), [255, 255, 255, 1] as C);
      const ink = over(parse(colour), ground);
      const [a, b] = [lum(ink), lum(ground)];
      const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      if (ratio < min)
        out.add(
          `${ratio.toFixed(2)} ${el.closest("[id]")?.id ?? ""} ${el.tagName.toLowerCase()}.${el.className} "${text.slice(0, 30)}"`,
        );
    };
    const shown = (el: Element) =>
      el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
      !el.closest(":disabled, [aria-disabled='true'], .vh, option, script, style");
    for (const el of document.querySelectorAll<HTMLInputElement>(":placeholder-shown"))
      if (el.placeholder.trim() && shown(el))
        measure(el, getComputedStyle(el, "::placeholder").color, el.placeholder);
    // What a field holds is no text node.
    const typed = "textarea, input:not([type=checkbox], [type=radio], [type=range])";
    for (const el of document.querySelectorAll<HTMLInputElement>(typed))
      if (el.value.trim() && shown(el)) measure(el, getComputedStyle(el).color, el.value);
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const el = n.parentElement;
      const text = n.textContent?.trim();
      if (!el || !text || !shown(el)) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      const box = range.getBoundingClientRect();
      if (box.width < 2 || box.height < 2) continue;
      measure(el, getComputedStyle(el).color, text);
    }
    return [...out];
  }, least);
}
