-- ==============================================================================
-- Taskly - Staging Database Migration: Persistent Server-Side Todo Tombstones
-- File: scripts/012_todo_tombstones.sql
-- ==============================================================================
-- Target Staging Project: Supabase PostgreSQL (PostgreSQL 14+) — ref: dhuxdiqtxdogsmdbgpzd
-- Target Objects: public.todo_tombstones, delete_todo_with_tombstone(TEXT),
--                 clear_completed_todos_with_tombstones()
-- Purpose:
--   Stores durable, strictly user-scoped deletion tombstones keyed by
--   (user_id, todo_id) so a stale offline client PATCH-to-POST fallback or
--   queued edit from another device can never recreate a deleted todo.
--   Because the primary key is composite (user_id, todo_id), tombstones are
--   completely isolated per user account and never block another user from
--   creating their own independent record.
--
-- Security Architecture:
--   1. Transactional execution (BEGIN ... COMMIT) & idempotent DDL.
--   2. Transaction staging marker (SET LOCAL taskly.target_project_ref) as an
--      operator assertion only — PostgreSQL custom settings are NOT
--      authoritative Supabase project detection. Still fails closed on
--      forbidden production ref (liucmamlownxfshnaxtc) or mismatched markers.
--   3. Foreign key fk_todo_tombstones_user references auth.users(id) ON DELETE CASCADE.
--   4. Mandatory user_id UUID NOT NULL with ENABLE ROW LEVEL SECURITY and explicit
--      NO FORCE ROW LEVEL SECURITY so client roles remain RLS-enforced while the
--      SECURITY DEFINER owner RPCs can write tombstones cleanly.
--   5. Single permissive 'authenticated' SELECT policy enforcing auth.uid() = user_id.
--      Authenticated clients have no INSERT, UPDATE, or DELETE policies or
--      privileges and cannot write to or delete from public.todo_tombstones.
--   6. Zero privileges granted to 'anon' or 'PUBLIC'; only SELECT granted to
--      'authenticated' (INSERT, UPDATE, DELETE, REFERENCES, TRIGGER, TRUNCATE
--      explicitly revoked).
--   7. Atomic SECURITY DEFINER RPCs (delete_todo_with_tombstone(TEXT) and
--      clear_completed_todos_with_tombstones()) delete from public.todos and
--      upsert tombstones inside a single PostgreSQL transaction after
--      verifying auth.uid() and authenticated role. Both RPCs are explicitly
--      owned by the verified Supabase migration owner ("postgres" with
--      BYPASSRLS) and validated by fail-closed migration checks.
--
-- NOTE: Intended for staging project dhuxdiqtxdogsmdbgpzd. Do NOT apply to
-- production database (liucmamlownxfshnaxtc) without separate authorization,
-- and never embed credentials or hardcoded connection details.
-- ==============================================================================

BEGIN;

SET LOCAL taskly.target_project_ref = 'dhuxdiqtxdogsmdbgpzd';

-- 0. Transaction Staging Marker & Production-Ref Guard (Operator Assertion Only)
-- IMPORTANT: Custom PostgreSQL settings reflect operator assertions within the
-- session/transaction and do NOT authoritatively prove the connected Supabase
-- project identity. Still fails closed on forbidden production ref
-- ('liucmamlownxfshnaxtc'), non-staging env settings, empty markers, or mismatches.
DO $$
DECLARE
  c_expected_ref CONSTANT TEXT := 'dhuxdiqtxdogsmdbgpzd';
  c_forbidden_prod_ref CONSTANT TEXT := 'liucmamlownxfshnaxtc';
  v_target_ref TEXT := NULLIF(btrim(COALESCE(pg_catalog.current_setting('taskly.target_project_ref', true), '')), '');
  v_expected_ref TEXT := NULLIF(btrim(COALESCE(pg_catalog.current_setting('taskly.expected_supabase_ref', true), '')), '');
  v_app_ref TEXT := NULLIF(btrim(COALESCE(pg_catalog.current_setting('app.supabase_project_ref', true), '')), '');
  v_sb_ref TEXT := NULLIF(btrim(COALESCE(pg_catalog.current_setting('supabase.project_ref', true), '')), '');
  v_taskly_env TEXT := NULLIF(lower(btrim(COALESCE(pg_catalog.current_setting('taskly.env', true), ''))), '');
  v_app_env TEXT := NULLIF(lower(btrim(COALESCE(pg_catalog.current_setting('app.environment', true), ''))), '');
  v_resolved_ref TEXT;
BEGIN
  IF v_taskly_env = 'production' OR v_app_env = 'production'
     OR (v_taskly_env IS NOT NULL AND v_taskly_env <> 'staging')
     OR (v_app_env IS NOT NULL AND v_app_env <> 'staging') THEN
    RAISE EXCEPTION 'MIGRATION ABORTED [012]: Environment lock rejected execution (taskly.env=%, app.environment=%). Staging only (%).',
      COALESCE(v_taskly_env, '<unset>'), COALESCE(v_app_env, '<unset>'), c_expected_ref
      USING ERRCODE = '42501';
  END IF;

  IF c_forbidden_prod_ref IN (v_target_ref, v_expected_ref, v_app_ref, v_sb_ref) THEN
    RAISE EXCEPTION 'MIGRATION ABORTED [012]: Refusing execution against forbidden production project ref "%". Locked strictly to staging ref "%".',
      c_forbidden_prod_ref, c_expected_ref
      USING ERRCODE = '42501';
  END IF;

  v_resolved_ref := COALESCE(v_target_ref, v_expected_ref, v_app_ref, v_sb_ref);

  IF v_resolved_ref IS NULL THEN
    RAISE EXCEPTION 'MIGRATION ABORTED [012]: Explicit staging project assertion required (%). Never allow production fallback.',
      c_expected_ref
      USING ERRCODE = '42501';
  END IF;

  IF (v_target_ref IS NOT NULL AND v_target_ref <> c_expected_ref)
     OR (v_expected_ref IS NOT NULL AND v_expected_ref <> c_expected_ref)
     OR (v_app_ref IS NOT NULL AND v_app_ref <> c_expected_ref)
     OR (v_sb_ref IS NOT NULL AND v_sb_ref <> c_expected_ref) THEN
    RAISE EXCEPTION 'MIGRATION ABORTED [012]: Staging project assertion mismatch (expected="%", target_ref=%, expected_ref=%, app_ref=%, supabase_ref=%). Aborting without fallback.',
      c_expected_ref,
      COALESCE(v_target_ref, '<unset>'),
      COALESCE(v_expected_ref, '<unset>'),
      COALESCE(v_app_ref, '<unset>'),
      COALESCE(v_sb_ref, '<unset>')
      USING ERRCODE = '42501';
  END IF;
END $$;

-- 1. Create composite-keyed user-scoped tombstones table & validate exact schema
CREATE TABLE IF NOT EXISTS public.todo_tombstones (
  user_id UUID NOT NULL,
  todo_id TEXT NOT NULL,
  deleted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, todo_id),
  CONSTRAINT fk_todo_tombstones_user
    FOREIGN KEY (user_id)
    REFERENCES auth.users(id)
    ON DELETE CASCADE
);

DO $$
DECLARE
  v_relkind "char";
  v_col RECORD;
  v_pk_cols NAME[];
  v_pk_validated BOOLEAN;
  v_fk_valid BOOLEAN := FALSE;
  v_bad_fk_details TEXT;
BEGIN
  SELECT c.relkind
  INTO v_relkind
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname = 'todo_tombstones';

  IF v_relkind IS DISTINCT FROM 'r' THEN
    RAISE EXCEPTION 'MIGRATION ABORTED [012]: public.todo_tombstones expected ordinary table (relkind=r), found %.',
      COALESCE(v_relkind::text, 'MISSING')
      USING ERRCODE = '42P01';
  END IF;

  -- Validate column types, nullability, and defaults
  FOR v_col IN
    WITH expected_cols(column_name, exp_udt, exp_nullable, exp_default_norm) AS (
      VALUES
        ('user_id',    'uuid',        'NO', NULL),
        ('todo_id',    'text',        'NO', NULL),
        ('deleted_at', 'timestamptz', 'NO', 'now()')
    )
    SELECT
      ec.*,
      c.data_type,
      c.udt_name,
      c.is_nullable,
      c.column_default,
      NULLIF(
        lower(btrim(regexp_replace(COALESCE(c.column_default, ''), '\s*::\s*(uuid|text|timestamptz|timestamp with time zone)\s*', '', 'gi'))),
        ''
      ) AS default_norm
    FROM expected_cols ec
    LEFT JOIN information_schema.columns c
      ON c.table_schema = 'public'
     AND c.table_name = 'todo_tombstones'
     AND c.column_name = ec.column_name
  LOOP
    IF v_col.data_type IS NULL
       OR v_col.udt_name IS DISTINCT FROM v_col.exp_udt
       OR v_col.is_nullable IS DISTINCT FROM v_col.exp_nullable
       OR (v_col.exp_default_norm IS NULL AND v_col.default_norm IS NOT NULL AND v_col.default_norm <> 'null')
       OR (v_col.exp_default_norm IS NOT NULL AND v_col.default_norm IS DISTINCT FROM v_col.exp_default_norm) THEN
      RAISE EXCEPTION 'MIGRATION ABORTED [012]: Conflicting column definition public.todo_tombstones.% (expected udt=%, nullable=%, default=%; found data_type=%, udt=%, nullable=%, default=%).',
        v_col.column_name, v_col.exp_udt, v_col.exp_nullable, COALESCE(v_col.exp_default_norm, 'NULL'),
        v_col.data_type, v_col.udt_name, v_col.is_nullable, COALESCE(v_col.column_default, 'NULL')
        USING ERRCODE = '42703';
    END IF;
  END LOOP;

  -- Validate primary key is exactly (user_id, todo_id) in that exact order
  SELECT
    c.convalidated,
    ARRAY(
      SELECT a.attname
      FROM pg_catalog.unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
      JOIN pg_catalog.pg_attribute a
        ON a.attrelid = t.oid
       AND a.attnum = k.attnum
       AND NOT a.attisdropped
      ORDER BY k.ord
    )
  INTO v_pk_validated, v_pk_cols
  FROM pg_catalog.pg_constraint c
  JOIN pg_catalog.pg_class t ON t.oid = c.conrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
  WHERE n.nspname = 'public'
    AND t.relname = 'todo_tombstones'
    AND c.contype = 'p';

  IF v_pk_validated IS DISTINCT FROM TRUE
     OR v_pk_cols IS DISTINCT FROM ARRAY['user_id', 'todo_id']::name[] THEN
    RAISE EXCEPTION 'MIGRATION ABORTED [012]: Primary key on public.todo_tombstones expected validated (user_id, todo_id), found (validated=%, cols=%).',
      v_pk_validated, v_pk_cols
      USING ERRCODE = '42P16';
  END IF;

  -- Validate foreign key fk_todo_tombstones_user -> auth.users(id) ON DELETE CASCADE
  SELECT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint c
    JOIN pg_catalog.pg_class t ON t.oid = c.conrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
    JOIN pg_catalog.pg_class ft ON ft.oid = c.confrelid
    JOIN pg_catalog.pg_namespace fn ON fn.oid = ft.relnamespace
    JOIN pg_catalog.pg_attribute la ON la.attrelid = t.oid AND la.attnum = c.conkey[1]
    JOIN pg_catalog.pg_attribute fa ON fa.attrelid = ft.oid AND fa.attnum = c.confkey[1]
    WHERE n.nspname = 'public'
      AND t.relname = 'todo_tombstones'
      AND c.conname = 'fk_todo_tombstones_user'
      AND c.contype = 'f'
      AND c.convalidated = TRUE
      AND c.confdeltype = 'c'
      AND array_length(c.conkey, 1) = 1
      AND array_length(c.confkey, 1) = 1
      AND la.attname = 'user_id'
      AND fn.nspname = 'auth'
      AND ft.relname = 'users'
      AND fa.attname = 'id'
  ) INTO v_fk_valid;

  IF NOT COALESCE(v_fk_valid, FALSE) THEN
    SELECT string_agg(
      format('%s(deltype=%s,validated=%s,target=%s.%s)', c.conname, c.confdeltype, c.convalidated, fn.nspname, ft.relname),
      '; '
    )
    INTO v_bad_fk_details
    FROM pg_catalog.pg_constraint c
    JOIN pg_catalog.pg_class t ON t.oid = c.conrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
    LEFT JOIN pg_catalog.pg_class ft ON ft.oid = c.confrelid
    LEFT JOIN pg_catalog.pg_namespace fn ON fn.oid = ft.relnamespace
    WHERE n.nspname = 'public'
      AND t.relname = 'todo_tombstones'
      AND c.contype = 'f';

    RAISE EXCEPTION 'MIGRATION ABORTED [012]: Foreign key fk_todo_tombstones_user on public.todo_tombstones must reference auth.users(id) with ON DELETE CASCADE (found: %).',
      COALESCE(v_bad_fk_details, 'NONE')
      USING ERRCODE = '42830';
  END IF;
END $$;

-- 2. Index for efficient per-user tombstone sync queries
CREATE INDEX IF NOT EXISTS idx_todo_tombstones_user_deleted_at
  ON public.todo_tombstones (user_id, deleted_at DESC);

-- 3. Enforce Row Level Security on client roles; keep NO FORCE so SECURITY DEFINER table owner can write
ALTER TABLE public.todo_tombstones ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.todo_tombstones NO FORCE ROW LEVEL SECURITY;

-- 4. Remove any legacy broad policies if present
DROP POLICY IF EXISTS "Allow public read access" ON public.todo_tombstones;
DROP POLICY IF EXISTS "Allow public insert access" ON public.todo_tombstones;
DROP POLICY IF EXISTS "Allow public update access" ON public.todo_tombstones;
DROP POLICY IF EXISTS "Allow public delete access" ON public.todo_tombstones;

-- 5. Create strict tenant-isolated authenticated SELECT policy (no INSERT/UPDATE/DELETE policies)
DROP POLICY IF EXISTS "todo_tombstones_select_authenticated" ON public.todo_tombstones;
CREATE POLICY "todo_tombstones_select_authenticated" ON public.todo_tombstones
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

-- Drop any previously applied INSERT, UPDATE, or DELETE policies so writes occur only via SECURITY DEFINER RPCs
DROP POLICY IF EXISTS "todo_tombstones_insert_authenticated" ON public.todo_tombstones;
DROP POLICY IF EXISTS "todo_tombstones_update_authenticated" ON public.todo_tombstones;
DROP POLICY IF EXISTS "todo_tombstones_delete_authenticated" ON public.todo_tombstones;

-- 6. Privileges lockdown (authenticated clients receive SELECT only; writes happen solely via SECURITY DEFINER RPCs)
REVOKE ALL ON TABLE public.todo_tombstones FROM PUBLIC;
REVOKE ALL ON TABLE public.todo_tombstones FROM anon;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.todo_tombstones FROM authenticated;
REVOKE REFERENCES, TRIGGER, TRUNCATE ON TABLE public.todo_tombstones FROM authenticated;
REVOKE ALL PRIVILEGES ON TABLE public.todo_tombstones FROM authenticated;

GRANT SELECT
  ON TABLE public.todo_tombstones
  TO authenticated;

-- 7. Atomic server-side deletion + tombstone persistence RPCs
CREATE OR REPLACE FUNCTION public.delete_todo_with_tombstone(p_todo_id TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_uid UUID;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL OR COALESCE(auth.role(), '') <> 'authenticated' THEN
    RAISE EXCEPTION 'Authentication required to delete todo'
      USING ERRCODE = '42501';
  END IF;

  IF p_todo_id IS NULL OR btrim(p_todo_id) = '' THEN
    RETURN FALSE;
  END IF;

  DELETE FROM public.todos
  WHERE id = p_todo_id
    AND user_id = v_uid;

  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  INSERT INTO public.todo_tombstones (user_id, todo_id, deleted_at)
  VALUES (v_uid, p_todo_id, NOW())
  ON CONFLICT (user_id, todo_id)
  DO UPDATE SET deleted_at = EXCLUDED.deleted_at;

  RETURN TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.clear_completed_todos_with_tombstones()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_uid UUID;
  v_deleted_count INTEGER := 0;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL OR COALESCE(auth.role(), '') <> 'authenticated' THEN
    RAISE EXCEPTION 'Authentication required to clear completed todos'
      USING ERRCODE = '42501';
  END IF;

  WITH deleted_rows AS (
    DELETE FROM public.todos
    WHERE user_id = v_uid
      AND completed = TRUE
    RETURNING id
  )
  INSERT INTO public.todo_tombstones (user_id, todo_id, deleted_at)
  SELECT v_uid, dr.id, NOW()
  FROM deleted_rows dr
  ON CONFLICT (user_id, todo_id)
  DO UPDATE SET deleted_at = EXCLUDED.deleted_at;

  GET DIAGNOSTICS v_deleted_count = ROW_COUNT;
  RETURN COALESCE(v_deleted_count, 0);
END;
$$;

-- 8. Pre-verify intended migration owner ("postgres") before assigning RPC ownership
DO $$
DECLARE
  v_role_exists BOOLEAN := FALSE;
  v_rolbypassrls BOOLEAN := FALSE;
BEGIN
  SELECT TRUE, r.rolbypassrls
  INTO v_role_exists, v_rolbypassrls
  FROM pg_catalog.pg_roles r
  WHERE r.rolname = 'postgres';

  IF NOT COALESCE(v_role_exists, FALSE) THEN
    RAISE EXCEPTION
      'MIGRATION ABORTED: Intended RPC owner role "postgres" does not exist.'
      USING ERRCODE = '42704';
  END IF;

  IF NOT COALESCE(v_rolbypassrls, FALSE) THEN
    RAISE EXCEPTION
      'MIGRATION ABORTED: Intended RPC owner role "postgres" does not have BYPASSRLS, which is required for DELETE on public.todos (FORCE ROW LEVEL SECURITY).'
      USING ERRCODE = '42501';
  END IF;

  IF NOT (
    pg_catalog.has_table_privilege('postgres', 'public.todos', 'SELECT')
    AND pg_catalog.has_table_privilege('postgres', 'public.todos', 'DELETE')
  ) THEN
    RAISE EXCEPTION
      'MIGRATION ABORTED: Role "postgres" lacks required SELECT/DELETE privileges on public.todos.'
      USING ERRCODE = '42501';
  END IF;

  IF NOT (
    pg_catalog.has_table_privilege('postgres', 'public.todo_tombstones', 'SELECT')
    AND pg_catalog.has_table_privilege('postgres', 'public.todo_tombstones', 'INSERT')
    AND pg_catalog.has_table_privilege('postgres', 'public.todo_tombstones', 'UPDATE')
  ) THEN
    RAISE EXCEPTION
      'MIGRATION ABORTED: Role "postgres" lacks required SELECT/INSERT/UPDATE privileges on public.todo_tombstones.'
      USING ERRCODE = '42501';
  END IF;
END $$;

ALTER FUNCTION public.delete_todo_with_tombstone(TEXT) OWNER TO postgres;
ALTER FUNCTION public.clear_completed_todos_with_tombstones() OWNER TO postgres;

REVOKE ALL ON FUNCTION public.delete_todo_with_tombstone(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.delete_todo_with_tombstone(TEXT) FROM anon;
REVOKE EXECUTE ON FUNCTION public.delete_todo_with_tombstone(TEXT) FROM service_role;
GRANT EXECUTE ON FUNCTION public.delete_todo_with_tombstone(TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.clear_completed_todos_with_tombstones() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.clear_completed_todos_with_tombstones() FROM anon;
REVOKE EXECUTE ON FUNCTION public.clear_completed_todos_with_tombstones() FROM service_role;
GRANT EXECUTE ON FUNCTION public.clear_completed_todos_with_tombstones() TO authenticated;

-- 9. Fail-closed verification: RPCs, index, RLS, policies (no unexpected permissive/restrictive), and ACLs
DO $$
DECLARE
  v_fn RECORD;
  v_expected_sigs TEXT[] := ARRAY[
    'public.delete_todo_with_tombstone(text)',
    'public.clear_completed_todos_with_tombstones()'
  ];
  v_sig TEXT;
  v_expected_ret REGTYPE;
  v_expected_nargs INTEGER;
  v_owner_name NAME;
  v_has_pinned_search_path BOOLEAN;
  v_public_has_execute BOOLEAN;
  v_auth_has_direct_execute BOOLEAN;
  v_unexpected_fn_grantees TEXT;
  v_idx_tbl NAME;
  v_idx_am NAME;
  v_idx_valid BOOLEAN;
  v_idx_ready BOOLEAN;
  v_idx_unique BOOLEAN;
  v_idx_primary BOOLEAN;
  v_idx_has_expr BOOLEAN;
  v_idx_has_pred BOOLEAN;
  v_idx_nkeyatts INTEGER;
  v_idx_natts INTEGER;
  v_idx_cols NAME[];
  v_idx_desc_flags BOOLEAN[];
  v_rls_enabled BOOLEAN;
  v_rls_forced BOOLEAN;
  v_policy_count INTEGER;
  v_unexpected_policies TEXT;
  v_pol RECORD;
  v_qual_norm TEXT;
  v_auth_privs TEXT[];
  v_grantable_cnt INTEGER;
  v_forbidden_auth_cnt INTEGER;
  v_unauth_cnt INTEGER;
BEGIN
  -- 9.1 Verify both RPC signatures, return types, ownership, BYPASSRLS, SECURITY DEFINER, search_path, and privileges
  FOREACH v_sig IN ARRAY v_expected_sigs LOOP
    IF v_sig = 'public.delete_todo_with_tombstone(text)' THEN
      v_expected_ret := 'boolean'::regtype;
      v_expected_nargs := 1;
    ELSE
      v_expected_ret := 'integer'::regtype;
      v_expected_nargs := 0;
    END IF;

    SELECT
      p.oid,
      p.prokind,
      p.pronargs,
      p.prorettype,
      p.prosecdef,
      p.proconfig,
      p.proowner,
      p.proacl,
      pg_catalog.pg_get_userbyid(p.proowner) AS owner_name,
      r.rolbypassrls
    INTO v_fn
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    JOIN pg_catalog.pg_roles r ON r.oid = p.proowner
    WHERE n.nspname = 'public'
      AND p.oid = pg_catalog.to_regprocedure(v_sig);

    IF NOT FOUND THEN
      RAISE EXCEPTION 'MIGRATION ABORTED: Required RPC % was not found after creation.', v_sig
        USING ERRCODE = '42883';
    END IF;

    IF v_fn.prokind IS DISTINCT FROM 'f'
       OR v_fn.pronargs IS DISTINCT FROM v_expected_nargs
       OR v_fn.prorettype IS DISTINCT FROM v_expected_ret THEN
      RAISE EXCEPTION 'MIGRATION ABORTED: RPC % signature/return mismatch (prokind=%, pronargs=%, prorettype=%).',
        v_sig, v_fn.prokind, v_fn.pronargs, v_fn.prorettype::regtype
        USING ERRCODE = '42883';
    END IF;

    v_owner_name := v_fn.owner_name;

    IF v_owner_name <> 'postgres' THEN
      RAISE EXCEPTION 'MIGRATION ABORTED: RPC % is owned by "%", expected "postgres".', v_sig, v_owner_name
        USING ERRCODE = '42501';
    END IF;

    IF NOT COALESCE(v_fn.rolbypassrls, FALSE) THEN
      RAISE EXCEPTION 'MIGRATION ABORTED: Owner "%" of RPC % lacks BYPASSRLS required for public.todos deletion.', v_owner_name, v_sig
        USING ERRCODE = '42501';
    END IF;

    IF NOT COALESCE(v_fn.prosecdef, FALSE) THEN
      RAISE EXCEPTION 'MIGRATION ABORTED: RPC % must be SECURITY DEFINER.', v_sig
        USING ERRCODE = '42501';
    END IF;

    SELECT EXISTS (
      SELECT 1
      FROM pg_catalog.unnest(COALESCE(v_fn.proconfig, ARRAY[]::TEXT[])) AS cfg
      WHERE pg_catalog.replace(cfg, ' ', '') = 'search_path=pg_catalog,pg_temp'
    )
    INTO v_has_pinned_search_path;

    IF NOT COALESCE(v_has_pinned_search_path, FALSE) THEN
      RAISE EXCEPTION 'MIGRATION ABORTED: RPC % does not have fixed search_path = pg_catalog, pg_temp.', v_sig
        USING ERRCODE = '42501';
    END IF;

    IF NOT (
      pg_catalog.has_table_privilege(v_owner_name, 'public.todos', 'SELECT')
      AND pg_catalog.has_table_privilege(v_owner_name, 'public.todos', 'DELETE')
      AND pg_catalog.has_table_privilege(v_owner_name, 'public.todo_tombstones', 'SELECT')
      AND pg_catalog.has_table_privilege(v_owner_name, 'public.todo_tombstones', 'INSERT')
      AND pg_catalog.has_table_privilege(v_owner_name, 'public.todo_tombstones', 'UPDATE')
    ) THEN
      RAISE EXCEPTION 'MIGRATION ABORTED: Owner "%" of RPC % lacks required table privileges on public.todos or public.todo_tombstones.', v_owner_name, v_sig
        USING ERRCODE = '42501';
    END IF;

    v_public_has_execute := FALSE;
    v_auth_has_direct_execute := FALSE;
    v_unexpected_fn_grantees := NULL;

    SELECT
      COALESCE(BOOL_OR(acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'), FALSE),
      COALESCE(BOOL_OR(r.rolname = 'authenticated' AND acl.privilege_type = 'EXECUTE'), FALSE),
      string_agg(
        DISTINCT CASE
          WHEN acl.grantee = 0 THEN 'PUBLIC'
          ELSE COALESCE(r.rolname, acl.grantee::text)
        END,
        ', '
      ) FILTER (
        WHERE acl.privilege_type = 'EXECUTE'
          AND acl.grantee <> v_fn.proowner
          AND COALESCE(r.rolname, '') <> 'authenticated'
      )
    INTO
      v_public_has_execute,
      v_auth_has_direct_execute,
      v_unexpected_fn_grantees
    FROM pg_catalog.aclexplode(
      COALESCE(v_fn.proacl, pg_catalog.acldefault('f', v_fn.proowner))
    ) AS acl
    LEFT JOIN pg_catalog.pg_roles r ON r.oid = acl.grantee;

    IF v_public_has_execute THEN
      RAISE EXCEPTION 'MIGRATION ABORTED: PUBLIC unexpectedly retains EXECUTE on %.', v_sig
        USING ERRCODE = '42501';
    END IF;

    IF v_unexpected_fn_grantees IS NOT NULL THEN
      RAISE EXCEPTION 'MIGRATION ABORTED [012]: Unexpected role(s) granted EXECUTE on % (expected only owner "%" and authenticated; found unexpected: %).',
        v_sig, v_owner_name, v_unexpected_fn_grantees
        USING ERRCODE = '42501';
    END IF;

    IF pg_catalog.has_function_privilege('anon', v_fn.oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'MIGRATION ABORTED: anon unexpectedly retains EXECUTE on %.', v_sig
        USING ERRCODE = '42501';
    END IF;

    IF NOT v_auth_has_direct_execute THEN
      RAISE EXCEPTION 'MIGRATION ABORTED [012]: authenticated lacks a direct EXECUTE grant in proacl on %.',
        v_sig
        USING ERRCODE = '42501';
    END IF;

    IF NOT pg_catalog.has_function_privilege('authenticated', v_fn.oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'MIGRATION ABORTED: authenticated is missing EXECUTE on %.', v_sig
        USING ERRCODE = '42501';
    END IF;
  END LOOP;

  -- 9.2 Verify index definition (table, btree, non-unique, columns, user_id ASC + deleted_at DESC, valid/ready)
  SELECT
    t.relname,
    am.amname,
    i.indisvalid,
    i.indisready,
    i.indisunique,
    i.indisprimary,
    (i.indexprs IS NOT NULL),
    (i.indpred IS NOT NULL),
    i.indnkeyatts::integer,
    i.indnatts::integer,
    ARRAY(
      SELECT a.attname
      FROM pg_catalog.unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord)
      LEFT JOIN pg_catalog.pg_attribute a
        ON a.attrelid = t.oid
       AND a.attnum = k.attnum
       AND NOT a.attisdropped
      ORDER BY k.ord
    ),
    ARRAY(
      SELECT ((k.opt & 1) = 1)
      FROM pg_catalog.unnest(i.indoption) WITH ORDINALITY AS k(opt, ord)
      ORDER BY k.ord
    )
  INTO
    v_idx_tbl,
    v_idx_am,
    v_idx_valid,
    v_idx_ready,
    v_idx_unique,
    v_idx_primary,
    v_idx_has_expr,
    v_idx_has_pred,
    v_idx_nkeyatts,
    v_idx_natts,
    v_idx_cols,
    v_idx_desc_flags
  FROM pg_catalog.pg_index i
  JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
  JOIN pg_catalog.pg_namespace cn ON cn.oid = c.relnamespace
  JOIN pg_catalog.pg_am am ON am.oid = c.relam
  JOIN pg_catalog.pg_class t ON t.oid = i.indrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
  WHERE cn.nspname = 'public'
    AND c.relname = 'idx_todo_tombstones_user_deleted_at'
    AND c.relkind = 'i'
    AND n.nspname = 'public';

  IF v_idx_tbl IS DISTINCT FROM 'todo_tombstones'
     OR v_idx_am IS DISTINCT FROM 'btree'
     OR v_idx_valid IS DISTINCT FROM TRUE
     OR v_idx_ready IS DISTINCT FROM TRUE
     OR v_idx_unique IS DISTINCT FROM FALSE
     OR v_idx_primary IS DISTINCT FROM FALSE
     OR v_idx_has_expr IS DISTINCT FROM FALSE
     OR v_idx_has_pred IS DISTINCT FROM FALSE
     OR v_idx_nkeyatts IS DISTINCT FROM 2
     OR v_idx_natts IS DISTINCT FROM 2
     OR v_idx_cols IS DISTINCT FROM ARRAY['user_id', 'deleted_at']::name[]
     OR v_idx_desc_flags IS DISTINCT FROM ARRAY[false, true]::boolean[] THEN
    RAISE EXCEPTION 'MIGRATION ABORTED [012]: Index public.idx_todo_tombstones_user_deleted_at conflict (table=%, am=%, valid=%, ready=%, unique=%, primary=%, expr=%, pred=%, nkeyatts=%, natts=%, cols=%, desc=%).',
      v_idx_tbl, v_idx_am, v_idx_valid, v_idx_ready, v_idx_unique, v_idx_primary, v_idx_has_expr, v_idx_has_pred, v_idx_nkeyatts, v_idx_natts, v_idx_cols, v_idx_desc_flags
      USING ERRCODE = '42P07';
  END IF;

  -- 9.3 Verify ENABLE RLS and NO FORCE RLS
  SELECT c.relrowsecurity, c.relforcerowsecurity
  INTO v_rls_enabled, v_rls_forced
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname = 'todo_tombstones'
    AND c.relkind = 'r';

  IF v_rls_enabled IS DISTINCT FROM TRUE OR v_rls_forced IS DISTINCT FROM FALSE THEN
    RAISE EXCEPTION 'MIGRATION ABORTED [012]: public.todo_tombstones must have ENABLE RLS (true) and NO FORCE RLS (false), found enabled=% forced=%.',
      v_rls_enabled, v_rls_forced
      USING ERRCODE = '42501';
  END IF;

  -- 9.4 Verify exact single permissive authenticated SELECT policy (no INSERT/UPDATE/DELETE, no unexpected permissive/restrictive)
  SELECT COUNT(*)
  INTO v_policy_count
  FROM pg_catalog.pg_policies
  WHERE schemaname = 'public'
    AND tablename = 'todo_tombstones';

  SELECT string_agg(format('%s(permissive=%s,cmd=%s)', quote_ident(policyname), permissive, cmd), ', ')
  INTO v_unexpected_policies
  FROM pg_catalog.pg_policies
  WHERE schemaname = 'public'
    AND tablename = 'todo_tombstones'
    AND policyname <> 'todo_tombstones_select_authenticated';

  IF v_policy_count IS DISTINCT FROM 1 OR v_unexpected_policies IS NOT NULL THEN
    RAISE EXCEPTION 'MIGRATION ABORTED [012]: Unexpected or missing RLS policy count on public.todo_tombstones (count=%, unexpected=%).',
      v_policy_count, COALESCE(v_unexpected_policies, 'NONE')
      USING ERRCODE = '42501';
  END IF;

  SELECT policyname, permissive, cmd, roles, qual, with_check
  INTO v_pol
  FROM pg_catalog.pg_policies
  WHERE schemaname = 'public'
    AND tablename = 'todo_tombstones'
    AND policyname = 'todo_tombstones_select_authenticated';

  v_qual_norm := regexp_replace(lower(COALESCE(v_pol.qual, '')), '["\s]', '', 'g');

  IF NOT FOUND
     OR v_pol.permissive IS DISTINCT FROM 'PERMISSIVE'
     OR v_pol.cmd IS DISTINCT FROM 'SELECT'
     OR v_pol.roles IS DISTINCT FROM ARRAY['authenticated']::name[]
     OR v_qual_norm !~ '^(\(+auth\.uid\(\)=user_id\)+|\(+user_id=auth\.uid\(\)\)+)$'
     OR v_pol.with_check IS NOT NULL THEN
    RAISE EXCEPTION 'MIGRATION ABORTED [012]: Policy todo_tombstones_select_authenticated validation failed (permissive=%, cmd=%, roles=%, qual=%, with_check=%).',
      v_pol.permissive, v_pol.cmd, v_pol.roles, COALESCE(v_pol.qual, 'NULL'), COALESCE(v_pol.with_check, 'NULL')
      USING ERRCODE = '42501';
  END IF;

  -- 9.5 Verify strict table privileges (authenticated SELECT only; zero anon/PUBLIC; zero DDL/write grants)
  IF NOT pg_catalog.has_table_privilege('authenticated', 'public.todo_tombstones', 'SELECT')
     OR pg_catalog.has_table_privilege('authenticated', 'public.todo_tombstones', 'INSERT')
     OR pg_catalog.has_table_privilege('authenticated', 'public.todo_tombstones', 'UPDATE')
     OR pg_catalog.has_table_privilege('authenticated', 'public.todo_tombstones', 'DELETE')
     OR pg_catalog.has_table_privilege('authenticated', 'public.todo_tombstones', 'REFERENCES')
     OR pg_catalog.has_table_privilege('authenticated', 'public.todo_tombstones', 'TRIGGER')
     OR pg_catalog.has_table_privilege('authenticated', 'public.todo_tombstones', 'TRUNCATE') THEN
    RAISE EXCEPTION 'MIGRATION ABORTED: authenticated privileges on public.todo_tombstones must be SELECT-only.'
      USING ERRCODE = '42501';
  END IF;

  WITH table_acl AS (
    SELECT
      CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE r.rolname END AS grantee_name,
      a.privilege_type,
      a.is_grantable
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL pg_catalog.aclexplode(COALESCE(c.relacl, pg_catalog.acldefault('r', c.relowner))) a
    LEFT JOIN pg_catalog.pg_roles r ON r.oid = a.grantee
    WHERE n.nspname = 'public'
      AND c.relname = 'todo_tombstones'
      AND c.relkind = 'r'
  )
  SELECT
    ARRAY_AGG(DISTINCT privilege_type ORDER BY privilege_type) FILTER (WHERE grantee_name = 'authenticated'),
    COUNT(*) FILTER (WHERE grantee_name = 'authenticated' AND is_grantable = TRUE),
    COUNT(*) FILTER (WHERE grantee_name = 'authenticated' AND privilege_type <> 'SELECT'),
    COUNT(*) FILTER (WHERE grantee_name IN ('anon', 'PUBLIC'))
  INTO
    v_auth_privs,
    v_grantable_cnt,
    v_forbidden_auth_cnt,
    v_unauth_cnt
  FROM table_acl;

  IF v_auth_privs IS DISTINCT FROM ARRAY['SELECT']::TEXT[]
     OR v_grantable_cnt > 0
     OR v_forbidden_auth_cnt > 0
     OR v_unauth_cnt > 0 THEN
    RAISE EXCEPTION 'MIGRATION ABORTED [012]: ACL inspection failed on public.todo_tombstones (auth_privs=%, grantable=%, forbidden_auth=%, anon_or_public=%).',
      COALESCE(array_to_string(v_auth_privs, ','), 'NONE'), v_grantable_cnt, v_forbidden_auth_cnt, v_unauth_cnt
      USING ERRCODE = '42501';
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- ==============================================================================
-- Rollback Instructions (Manual):
--   BEGIN;
--   DROP FUNCTION IF EXISTS public.clear_completed_todos_with_tombstones();
--   DROP FUNCTION IF EXISTS public.delete_todo_with_tombstone(TEXT);
--   DROP TABLE IF EXISTS public.todo_tombstones;
--   NOTIFY pgrst, 'reload schema';
--   COMMIT;
-- ==============================================================================
