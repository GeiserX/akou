/**
 * How much larger than its window's own units the system draws a page (docs/TRAPS.md DK-W3).
 *
 * WebKitGTK zooms a page by the desktop's text size (`gtk-xft-dpi`), and GTK leaves the window
 * alone. Plasma puts its display scale there for XWayland, and GNOME its "Large Text". A page at
 * 200% then has 240 px in a window made 480 wide, so a window that must hold the page's words has
 * to be asked for that much larger.
 *
 * `devicePixelRatio` holds that zoom times the pixels the screen has for each unit of the window,
 * which is a whole number in GTK. The window's size against the page's tells the two apart. That
 * comparison alone is not enough: while a window resizes, one side is still the old size.
 */
export function pageScale(outerWidth: number, innerWidth: number, pixelRatio: number): number {
  if (!(outerWidth > 0 && innerWidth > 0 && pixelRatio > 0)) return 1;
  return pixelRatio / Math.max(1, Math.round((pixelRatio * innerWidth) / outerWidth));
}
