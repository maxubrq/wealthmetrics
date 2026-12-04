/** Text helpers for matching statement descriptions. */

/** Lower case, no Vietnamese diacritics, single spaces: "Chuyển  tiền ĐIỆN" → "chuyen tien dien". */
export function fold(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The stable part of a description, as a starting pattern for a "next time" rule: folded, without
 * tokens that contain digits (amounts, dates, reference numbers), at most 6 words.
 */
export function suggestPattern(description: string): string {
  const words = fold(description)
    .replace(/[^\p{L}\p{N} ]+/gu, ' ')
    .split(' ')
    .filter((w) => w && !/\d/.test(w));
  return words.slice(0, 6).join(' ');
}

/** Folded, with punctuation as spaces: what "contains" patterns compare ("GRAB*FOOD" → "grab food"). */
export function loose(s: string): string {
  return fold(s).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}
