export const TEMPLATE_DB = 'wm_template';

/** Test-only passwords for the local roles (CLAUDE.md rule 7); real ones live in env vars only. */
export const TEST_ROLES = {
  wm_owner: 'wm_owner_test',
  wm_app: 'wm_app_test',
  wm_backup: 'wm_backup_test',
} as const;
export type TestRole = keyof typeof TEST_ROLES;

export function withDatabase(url: string, db: string): string {
  const u = new URL(url);
  u.pathname = `/${db}`;
  return u.toString();
}

/** The same server and database, logged in as one of the wm_ roles. */
export function asRole(url: string, role: TestRole): string {
  const u = new URL(url);
  u.username = role;
  u.password = TEST_ROLES[role];
  return u.toString();
}
