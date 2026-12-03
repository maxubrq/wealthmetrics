/**
 * Size of the hero number, DESIGN_STYLE.md §3.2: as large as fits on one line, a multiple of 8,
 * clamped 48–192. Pixel sizes are layout numbers, not money.
 */
export function fitSize(m: { containerWidth: number; unitWidth: number; widthAt100: number }): number {
  if (m.widthAt100 <= 0) return 48;
  const raw = Math.floor((100 * (m.containerWidth - m.unitWidth - 8)) / m.widthAt100);
  return Math.min(192, Math.max(48, Math.floor(raw / 8) * 8));
}
