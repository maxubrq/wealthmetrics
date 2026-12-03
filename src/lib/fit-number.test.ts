import { describe, expect, it } from 'vitest';
import { fitSize } from './fit-number';

describe('fitSize (§3.2)', () => {
  it('fills the width, rounded down to a multiple of 8', () => {
    // 100 × (900 − 20 − 8) / 600 = 145.33 → 144
    expect(fitSize({ containerWidth: 900, unitWidth: 20, widthAt100: 600 })).toBe(144);
  });
  it('clamps to 48..192', () => {
    expect(fitSize({ containerWidth: 5000, unitWidth: 20, widthAt100: 300 })).toBe(192);
    expect(fitSize({ containerWidth: 200, unitWidth: 20, widthAt100: 900 })).toBe(48);
  });
  it('is always a multiple of 8', () => {
    for (let w = 300; w < 2000; w += 37) {
      expect(fitSize({ containerWidth: w, unitWidth: 18, widthAt100: 640 }) % 8).toBe(0);
    }
  });
  it('handles a zero-width measurement', () => {
    expect(fitSize({ containerWidth: 800, unitWidth: 20, widthAt100: 0 })).toBe(48);
  });
});
