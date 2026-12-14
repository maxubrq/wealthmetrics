import type { Sql } from './client';

/**
 * Every rule-7 requirement that can be read from the catalog, as a list of human-readable
 * problems (empty = compliant). Run against the real database in tests; a new wm_ table created
 * without RLS, policies or grants shows up here.
 */
export async function catalogProblems(sql: Sql): Promise<string[]> {
  const problems: string[] = [];

  const tables = await sql<
    { name: string; owner: string; rls: boolean; forced: boolean; app_select: boolean; app_policies: number; backup_select: boolean; backup_policies: number }[]
  >`
    select c.relname as name, pg_get_userbyid(c.relowner) as owner,
           c.relrowsecurity as rls, c.relforcerowsecurity as forced,
           has_table_privilege('wm_app', c.oid, 'SELECT') as app_select,
           (select count(*)::int from pg_policy p where p.polrelid = c.oid
             and 'wm_app'::regrole = any (p.polroles)) as app_policies,
           has_table_privilege('wm_backup', c.oid, 'SELECT') as backup_select,
           (select count(*)::int from pg_policy p where p.polrelid = c.oid and p.polcmd = 'r'
             and 'wm_backup'::regrole = any (p.polroles)) as backup_policies
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p') and c.relname like 'wm\\_%'
    order by c.relname`;
  if (tables.length === 0) problems.push('no wm_ tables found');
  for (const t of tables) {
    if (t.owner !== 'wm_owner') problems.push(`${t.name}: owned by ${t.owner}, not wm_owner`);
    if (!t.rls) problems.push(`${t.name}: row level security not enabled`);
    if (!t.forced) problems.push(`${t.name}: row level security not forced`);
    if (!t.app_select) problems.push(`${t.name}: no SELECT grant for wm_app`);
    if (t.app_policies === 0) problems.push(`${t.name}: no policy for wm_app`);
    if (!t.backup_select) problems.push(`${t.name}: no SELECT grant for wm_backup`);
    if (t.backup_policies === 0) problems.push(`${t.name}: no SELECT policy for wm_backup`);
  }

  // Sequences: pg_dump reads last_value of every sequence in public, so wm_backup needs SELECT on each.
  const seqs = await sql<{ name: string }[]>`
    select c.relname as name
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and case when c.relkind = 'S' then not has_sequence_privilege('wm_backup', c.oid, 'SELECT') else false end
    order by c.relname`;
  for (const s of seqs) problems.push(`${s.name}: no SELECT grant for wm_backup`);

  // Policies open only to wm_app (any command) and wm_backup (SELECT), never to PUBLIC or others.
  const policies = await sql<{ tbl: string; name: string; cmd: string; roles: string[] }[]>`
    select c.relname as tbl, p.polname as name, p.polcmd::text as cmd,
           array(select case when r = 0 then 'PUBLIC' else pg_get_userbyid(r) end from unnest(p.polroles) r) as roles
    from pg_policy p join pg_class c on c.oid = p.polrelid join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'`;
  for (const p of policies) {
    for (const r of p.roles) {
      if (r === 'wm_app') continue;
      if (r === 'wm_backup' && p.cmd === 'r') continue;
      problems.push(`${p.tbl}: policy ${p.name} (${p.cmd}) opens to ${r}`);
    }
  }

  // Privileges nobody but the owner may hold, on any table in public.
  const privs = await sql<{ tbl: string; role: string; priv: string }[]>`
    select c.relname as tbl, r.role, x.priv
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    cross join (values ('wm_app'), ('wm_backup')) r(role)
    cross join (values ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) x(priv)
    where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm')
      and has_table_privilege(r.role, c.oid, x.priv)
    union all
    select c.relname, 'wm_backup', x.priv
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    cross join (values ('INSERT'), ('UPDATE')) x(priv)
    where n.nspname = 'public' and c.relkind in ('r', 'p') and has_table_privilege('wm_backup', c.oid, x.priv)`;
  for (const p of privs) problems.push(`${p.tbl}: ${p.role} has ${p.priv}`);

  // Functions: owned by wm_owner, search_path pinned, not callable by PUBLIC or wm_app.
  const fns = await sql<{ sig: string; owner: string; config: string[] | null; public_exec: boolean; app_exec: boolean }[]>`
    select p.oid::regprocedure::text as sig, pg_get_userbyid(p.proowner) as owner, p.proconfig as config,
           exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                   where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public_exec,
           has_function_privilege('wm_app', p.oid, 'EXECUTE') as app_exec
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname like 'wm\\_%'`;
  if (fns.length === 0) problems.push('no wm_ functions found');
  for (const f of fns) {
    if (f.owner !== 'wm_owner') problems.push(`${f.sig}: owned by ${f.owner}`);
    if (!(f.config ?? []).includes('search_path=pg_catalog, public, pg_temp')) {
      problems.push(`${f.sig}: search_path not pinned (${(f.config ?? []).join(';') || 'none'})`);
    }
    if (f.public_exec) problems.push(`${f.sig}: EXECUTE granted to PUBLIC`);
    if (f.app_exec) problems.push(`${f.sig}: EXECUTE granted to wm_app`);
  }

  // Roles: wm_app and wm_backup own nothing and cannot become wm_owner.
  const owned = await sql<{ what: string }[]>`
    select 'table ' || relname as what from pg_class where pg_get_userbyid(relowner) in ('wm_app', 'wm_backup')
    union all select 'function ' || proname from pg_proc where pg_get_userbyid(proowner) in ('wm_app', 'wm_backup')
    union all select 'type ' || typname from pg_type where pg_get_userbyid(typowner) in ('wm_app', 'wm_backup')
    union all select 'schema ' || nspname from pg_namespace where pg_get_userbyid(nspowner) in ('wm_app', 'wm_backup')
    union all select 'database ' || datname from pg_database where pg_get_userbyid(datdba) in ('wm_app', 'wm_backup')`;
  for (const o of owned) problems.push(`runtime/backup role owns ${o.what}`);

  const [roles] = await sql<{ app_owner: boolean; backup_owner: boolean; app_attr: boolean; backup_attr: boolean }[]>`
    select pg_has_role('wm_app', 'wm_owner', 'MEMBER') as app_owner,
           pg_has_role('wm_backup', 'wm_owner', 'MEMBER') as backup_owner,
           (select rolsuper or rolcreaterole or rolcreatedb or rolbypassrls from pg_roles where rolname = 'wm_app') as app_attr,
           (select rolsuper or rolcreaterole or rolcreatedb or rolbypassrls from pg_roles where rolname = 'wm_backup') as backup_attr`;
  if (roles?.app_owner) problems.push('wm_app is a member of wm_owner');
  if (roles?.backup_owner) problems.push('wm_backup is a member of wm_owner');
  if (roles?.app_attr) problems.push('wm_app has SUPERUSER, CREATEROLE, CREATEDB or BYPASSRLS');
  if (roles?.backup_attr) problems.push('wm_backup has SUPERUSER, CREATEROLE, CREATEDB or BYPASSRLS');

  const [schema] = await sql<{ app_create: boolean; backup_create: boolean }[]>`
    select has_schema_privilege('wm_app', 'public', 'CREATE') as app_create,
           has_schema_privilege('wm_backup', 'public', 'CREATE') as backup_create`;
  if (schema?.app_create) problems.push('wm_app can CREATE in schema public');
  if (schema?.backup_create) problems.push('wm_backup can CREATE in schema public');

  return problems;
}
