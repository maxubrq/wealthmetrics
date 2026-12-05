import { describe, expect, it } from 'vitest';
import manifest from '@/app/manifest';

describe('web app manifest', () => {
  const m = manifest();
  it('has the fixed identity and display fields', () => {
    expect(m.name).toBe('WealthMetrics');
    expect(m.short_name).toBe('WealthMetrics');
    expect(m.start_url).toBe('/');
    expect(m.scope).toBe('/');
    expect(m.display).toBe('standalone');
    expect(m.background_color).toBe('#0B0B0B');
    expect(m.theme_color).toBe('#0B0B0B');
  });
  it('declares 192 and 512 PNG icons, 512 also maskable', () => {
    const icons = m.icons ?? [];
    expect(icons.find((i) => i.sizes === '192x192')?.type).toBe('image/png');
    expect(icons.find((i) => i.sizes === '512x512' && i.purpose !== 'maskable')?.type).toBe('image/png');
    expect(icons.some((i) => i.sizes === '512x512' && i.purpose === 'maskable')).toBe(true);
  });
});
