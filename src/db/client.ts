import postgres from 'postgres';

export type Sql = postgres.Sql;
/** A connection usable inside or outside `sql.begin()`. */
export type Tx = postgres.Sql | postgres.TransactionSql;

/**
 * postgres.js client tuned for this app:
 * - `prepare: false` because Supabase's transaction pooler (port 6543) does not support prepared
 *   statements (CLAUDE.md rule 5). Tests use the same setting.
 * - `numeric` stays a string (postgres.js default): money is parsed with decimal.js, never Number.
 * - `date` stays 'YYYY-MM-DD' instead of a JS Date, so business dates never shift by time zone.
 * - `int8` (ids, counts) becomes a JS number; ids stay far below 2^53.
 */
export function createSql(url: string, options: { max?: number } = {}): Sql {
  return postgres(url, {
    prepare: false,
    max: options.max ?? 5,
    onnotice: () => {},
    types: {
      date: {
        to: 1082,
        from: [1082],
        serialize: (x: string) => x,
        parse: (x: string) => x,
      },
      int8: {
        to: 20,
        from: [20],
        serialize: (x: number) => String(x),
        parse: (x: string) => Number.parseInt(x, 10),
      },
    },
  });
}

const globalForSql = globalThis as unknown as { wmSql?: Sql };

/** Role names the runtime must never connect as (CLAUDE.md rule 7). */
const FORBIDDEN_RUNTIME_ROLES = ['wm_owner', 'postgres', 'supabase_admin', 'service_role'];

/**
 * Throw if a runtime URL logs in as an owner or admin role. Supabase pooler user names look like
 * "wm_app.<project-ref>"; the part before the first dot is the role.
 */
export function assertRuntimeUrl(url: string): void {
  const user = decodeURIComponent(new URL(url).username);
  const role = user.split('.')[0] ?? '';
  if (FORBIDDEN_RUNTIME_ROLES.includes(role)) {
    throw new Error(`DATABASE_URL must use the runtime role wm_app, not ${role} (see docs/DEPLOY.md)`);
  }
}

/** App-wide client (one per server process; survives dev hot reloads). */
export function getSql(): Sql {
  if (!globalForSql.wmSql) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error('DATABASE_URL is not set');
    assertRuntimeUrl(url);
    globalForSql.wmSql = createSql(url);
  }
  return globalForSql.wmSql;
}
