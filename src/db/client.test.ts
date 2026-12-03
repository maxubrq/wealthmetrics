import { describe, expect, it } from 'vitest';
import { assertRuntimeUrl } from './client';

describe('assertRuntimeUrl', () => {
  it('accepts wm_app, direct or through the Supabase pooler', () => {
    expect(() => assertRuntimeUrl('postgres://wm_app:x@localhost:5432/db')).not.toThrow();
    expect(() =>
      assertRuntimeUrl('postgresql://wm_app.abcdefghijklmnop:x@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres'),
    ).not.toThrow();
  });

  it('refuses owner and admin roles, with or without a project ref', () => {
    for (const user of ['wm_owner', 'wm_owner.abcdefghijklmnop', 'postgres', 'postgres.abcdefghijklmnop', 'supabase_admin']) {
      expect(() => assertRuntimeUrl(`postgres://${user}:x@host:6543/postgres`)).toThrow(/wm_app/);
    }
  });
});
