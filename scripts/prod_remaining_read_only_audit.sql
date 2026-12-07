-- ==============================================================================
-- Taskly - Consolidated Read-Only Production Audit (Remaining Unknowns Only)
-- File: scripts/prod_remaining_read_only_audit.sql
-- Target Production Project: liucmamlownxfshnaxtc (https://liucmamlownxfshnaxtc.supabase.co)
--
-- Already Verified (NOT repeated here):
--   - Target project ref: liucmamlownxfshnaxtc
--   - Migration 010: all 10 checked columns PRESENT
--   - Migration 011: public.todos.completed_at MISSING
--   - Role postgres: rolbypassrls = true, rolsuper = false
--
-- Strictly Read-Only: Single SELECT ... UNION ALL query using catalog views only.
-- Zero DDL, zero DML, zero GRANT/REVOKE, zero mutating calls.
-- ==============================================================================

WITH
-- 1. Migration 010 predecessor columns (003/004/005)
audit_010_prereqs AS (
  SELECT
    10 AS sort_order,
    '010_prereq_col'::text AS check_group,
    (e.table_name || '.' || e.column_name)::text AS object_name,
    CASE WHEN c.udt_name IS NOT NULL THEN 'PRESENT' ELSE 'MISSING' END AS status,
    format('udt=%s nullable=%s', COALESCE(c.udt_name, 'NONE'), COALESCE(c.is_nullable, 'NONE')) AS details
  FROM (
    VALUES
      ('smart_routine_completions', 'status'),
      ('smart_routine_completions', 'original_date'),
      ('smart_routine_completions', 'title_override'),
      ('smart_routine_reports',     'is_streak_qualified'),
      ('smart_routine_settings',    'streak_reset_at')
  ) AS e(table_name, column_name)
  LEFT JOIN information_schema.columns c
    ON c.table_schema = 'public'
   AND c.table_name = e.table_name
   AND c.column_name = e.column_name
),

-- 2. Migration 010 constraints
audit_010_constraints AS (
  SELECT
    20 AS sort_order,
    '010_constraint'::text AS check_group,
    (e.table_name || '.' || e.conname)::text AS object_name,
    CASE WHEN con.oid IS NOT NULL THEN 'PRESENT' ELSE 'MISSING' END AS status,
    COALESCE(
      format('type=%s validated=%s def=%s', con.contype, con.convalidated, pg_catalog.pg_get_constraintdef(con.oid, true)),
      'Not present'
    ) AS details
  FROM (
    VALUES
      ('smart_routines',            'chk_smart_routines_recurrence'),
      ('smart_routines',            'chk_smart_routines_date_range'),
      ('smart_routine_completions', 'uq_smart_completions_user_routine_date')
  ) AS e(table_name, conname)
  LEFT JOIN pg_catalog.pg_class t
    ON t.relname = e.table_name
   AND t.relnamespace = 'public'::regnamespace
   AND t.relkind = 'r'
  LEFT JOIN pg_catalog.pg_constraint con
    ON con.conrelid = t.oid
   AND con.conname = e.conname
),

-- 3. Migration 010 indexes
audit_010_indexes AS (
  SELECT
    30 AS sort_order,
    '010_index'::text AS check_group,
    e.idx_name::text AS object_name,
    CASE
      WHEN idx.oid IS NOT NULL THEN 'PRESENT'
      WHEN e.idx_name = 'idx_smart_completions_user_routine_date' THEN 'DROPPED_OK'
      ELSE 'MISSING'
    END AS status,
    COALESCE(
      format('valid=%s ready=%s unique=%s def=%s', i.indisvalid, i.indisready, i.indisunique, pg_catalog.pg_get_indexdef(idx.oid)),
      'Not present'
    ) AS details
  FROM (
    VALUES
      ('idx_smart_routines_user_active'),
      ('idx_smart_completions_user_routine_date')
  ) AS e(idx_name)
  LEFT JOIN pg_catalog.pg_class idx
    ON idx.relname = e.idx_name
   AND idx.relnamespace = 'public'::regnamespace
   AND idx.relkind = 'i'
  LEFT JOIN pg_catalog.pg_index i ON i.indexrelid = idx.oid
),

-- 4. Migration 010 RLS state & table ACLs
audit_010_rls_acls AS (
  SELECT
    40 AS sort_order,
    '010_rls_and_acl'::text AS check_group,
    e.table_name::text AS object_name,
    CASE
      WHEN c.oid IS NULL THEN 'MISSING'
      WHEN c.relrowsecurity = true AND c.relforcerowsecurity = false THEN 'PRESENT'
      ELSE 'MISMATCH'
    END AS status,
    COALESCE(
      format(
        'owner=%s rls=%s force_rls=%s acl=[%s]',
        pg_catalog.pg_get_userbyid(c.relowner),
        c.relrowsecurity,
        c.relforcerowsecurity,
        COALESCE(
          (
            SELECT string_agg(
              (CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE COALESCE(r.rolname, a.grantee::text) END) || ':' || a.privilege_type,
              ', '
              ORDER BY (CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE COALESCE(r.rolname, a.grantee::text) END) || ':' || a.privilege_type
            )
            FROM pg_catalog.aclexplode(COALESCE(c.relacl, pg_catalog.acldefault('r', c.relowner))) a
            LEFT JOIN pg_catalog.pg_roles r ON r.oid = a.grantee
          ),
          'DEFAULT'
        )
      ),
      'Table not found'
    ) AS details
  FROM (
    VALUES
      ('smart_routines'),
      ('smart_routine_completions'),
      ('smart_routine_reports'),
      ('smart_routine_settings')
  ) AS e(table_name)
  LEFT JOIN pg_catalog.pg_class c
    ON c.relname = e.table_name
   AND c.relnamespace = 'public'::regnamespace
   AND c.relkind = 'r'
),

-- 5. Migration 010 RLS policies summary
audit_010_policies AS (
  SELECT
    50 AS sort_order,
    '010_policies'::text AS check_group,
    e.table_name::text AS object_name,
    CASE WHEN COUNT(p.policyname) = 4 THEN 'PRESENT' ELSE 'MISMATCH_OR_MISSING' END AS status,
    format(
      'count=%s policies=[%s]',
      COUNT(p.policyname),
      COALESCE(
        string_agg(
          format('%s(%s,%s,roles=%s,qual=%s,chk=%s)', p.policyname, p.cmd, p.permissive, array_to_string(p.roles, ','), COALESCE(p.qual, 'NULL'), COALESCE(p.with_check, 'NULL')),
          ' | '
          ORDER BY p.policyname
        ),
        'NONE'
      )
    ) AS details
  FROM (
    VALUES
      ('smart_routines'),
      ('smart_routine_completions'),
      ('smart_routine_reports'),
      ('smart_routine_settings')
  ) AS e(table_name)
  LEFT JOIN pg_catalog.pg_policies p
    ON p.schemaname = 'public'
   AND p.tablename = e.table_name
  GROUP BY e.table_name
),

-- 6. Migration 011 remaining prerequisites & RLS/index on public.todos
audit_011_prereqs AS (
  SELECT
    60 AS sort_order,
    '011_todos_prereq'::text AS check_group,
    ('todos.' || e.column_name)::text AS object_name,
    CASE
      WHEN c.udt_name = e.exp_udt AND (e.exp_nullable IS NULL OR c.is_nullable = e.exp_nullable) THEN 'PRESENT'
      ELSE 'MISSING_OR_MISMATCH'
    END AS status,
    format('udt=%s nullable=%s default=%s', COALESCE(c.udt_name, 'NONE'), COALESCE(c.is_nullable, 'NONE'), COALESCE(c.column_default, 'NULL')) AS details
  FROM (
    VALUES
      ('user_id',    'uuid',        'NO'),
      ('completed',  'bool',        NULL),
      ('created_at', 'timestamptz', NULL),
      ('updated_at', 'timestamptz', NULL)
  ) AS e(column_name, exp_udt, exp_nullable)
  LEFT JOIN information_schema.columns c
    ON c.table_schema = 'public'
   AND c.table_name = 'todos'
   AND c.column_name = e.column_name
),
audit_011_rls_idx AS (
  SELECT
    65 AS sort_order,
    '011_todos_rls'::text AS check_group,
    'public.todos'::text AS object_name,
    CASE WHEN c.relrowsecurity = true AND c.relforcerowsecurity = true THEN 'PRESENT' ELSE 'MISMATCH_OR_MISSING' END AS status,
    COALESCE(format('owner=%s rls=%s force_rls=%s', pg_catalog.pg_get_userbyid(c.relowner), c.relrowsecurity, c.relforcerowsecurity), 'MISSING') AS details
  FROM pg_catalog.pg_class c
  WHERE c.relnamespace = 'public'::regnamespace AND c.relname = 'todos' AND c.relkind = 'r'
  UNION ALL
  SELECT
    66 AS sort_order,
    '011_index'::text AS check_group,
    'idx_todos_user_completed_at'::text AS object_name,
    CASE WHEN idx.oid IS NOT NULL THEN 'PRESENT' ELSE 'MISSING' END AS status,
    COALESCE(format('valid=%s unique=%s def=%s', i.indisvalid, i.indisunique, pg_catalog.pg_get_indexdef(idx.oid)), 'Not present') AS details
  FROM (SELECT 'idx_todos_user_completed_at'::name AS idx_name) e
  LEFT JOIN pg_catalog.pg_class idx
    ON idx.relname = e.idx_name
   AND idx.relnamespace = 'public'::regnamespace
   AND idx.relkind = 'i'
  LEFT JOIN pg_catalog.pg_index i ON i.indexrelid = idx.oid
),

-- 7. Migration 012 todo_tombstones table, columns, constraints, indexes, policies, ACLs
audit_012_table AS (
  SELECT
    70 AS sort_order,
    '012_table'::text AS check_group,
    'public.todo_tombstones'::text AS object_name,
    CASE WHEN c.oid IS NOT NULL THEN 'PRESENT' ELSE 'MISSING' END AS status,
    COALESCE(
      format(
        'owner=%s rls=%s force_rls=%s acl=[%s]',
        pg_catalog.pg_get_userbyid(c.relowner),
        c.relrowsecurity,
        c.relforcerowsecurity,
        COALESCE(
          (
            SELECT string_agg(
              (CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE COALESCE(r.rolname, a.grantee::text) END) || ':' || a.privilege_type,
              ', '
              ORDER BY (CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE COALESCE(r.rolname, a.grantee::text) END) || ':' || a.privilege_type
            )
            FROM pg_catalog.aclexplode(COALESCE(c.relacl, pg_catalog.acldefault('r', c.relowner))) a
            LEFT JOIN pg_catalog.pg_roles r ON r.oid = a.grantee
          ),
          'DEFAULT'
        )
      ),
      'Table does not exist'
    ) AS details
  FROM (SELECT 'todo_tombstones'::name AS tbl_name) e
  LEFT JOIN pg_catalog.pg_class c
    ON c.relname = e.tbl_name
   AND c.relnamespace = 'public'::regnamespace
   AND c.relkind = 'r'
),
audit_012_columns AS (
  SELECT
    75 AS sort_order,
    '012_column'::text AS check_group,
    ('todo_tombstones.' || e.col_name)::text AS object_name,
    CASE WHEN c.udt_name IS NOT NULL THEN 'PRESENT' ELSE 'MISSING' END AS status,
    COALESCE(format('udt=%s nullable=%s default=%s', c.udt_name, c.is_nullable, COALESCE(c.column_default, 'NULL')), 'Column does not exist') AS details
  FROM (VALUES ('user_id'), ('todo_id'), ('deleted_at')) AS e(col_name)
  LEFT JOIN information_schema.columns c
    ON c.table_schema = 'public'
   AND c.table_name = 'todo_tombstones'
   AND c.column_name = e.col_name
),
audit_012_constraints AS (
  SELECT
    80 AS sort_order,
    '012_constraint'::text AS check_group,
    ('todo_tombstones.' || e.kind_label)::text AS object_name,
    CASE WHEN con.oid IS NOT NULL THEN 'PRESENT' ELSE 'MISSING' END AS status,
    COALESCE(
      format('name=%s contype=%s validated=%s deltype=%s def=%s', con.conname, con.contype, con.convalidated, con.confdeltype, pg_catalog.pg_get_constraintdef(con.oid, true)),
      'Not present'
    ) AS details
  FROM (
    VALUES ('p'::"char", 'primary_key'), ('f'::"char", 'foreign_key')
  ) AS e(contype, kind_label)
  LEFT JOIN pg_catalog.pg_class t
    ON t.relname = 'todo_tombstones'
   AND t.relnamespace = 'public'::regnamespace
   AND t.relkind = 'r'
  LEFT JOIN pg_catalog.pg_constraint con
    ON con.conrelid = t.oid
   AND con.contype = e.contype
),
audit_012_index_policy AS (
  SELECT
    85 AS sort_order,
    '012_index'::text AS check_group,
    'idx_todo_tombstones_user_deleted_at'::text AS object_name,
    CASE WHEN idx.oid IS NOT NULL THEN 'PRESENT' ELSE 'MISSING' END AS status,
    COALESCE(format('valid=%s unique=%s am=%s def=%s', i.indisvalid, i.indisunique, am.amname, pg_catalog.pg_get_indexdef(idx.oid)), 'Not present') AS details
  FROM (SELECT 'idx_todo_tombstones_user_deleted_at'::name AS idx_name) e
  LEFT JOIN pg_catalog.pg_class idx
    ON idx.relname = e.idx_name
   AND idx.relnamespace = 'public'::regnamespace
   AND idx.relkind = 'i'
  LEFT JOIN pg_catalog.pg_index i ON i.indexrelid = idx.oid
  LEFT JOIN pg_catalog.pg_am am ON am.oid = idx.relam
  UNION ALL
  SELECT
    88 AS sort_order,
    '012_policies'::text AS check_group,
    'public.todo_tombstones'::text AS object_name,
    CASE WHEN COUNT(p.policyname) > 0 THEN 'PRESENT' ELSE 'MISSING' END AS status,
    format(
      'count=%s policies=[%s]',
      COUNT(p.policyname),
      COALESCE(
        string_agg(
          format('%s(%s,%s,roles=%s,qual=%s)', p.policyname, p.cmd, p.permissive, array_to_string(p.roles, ','), COALESCE(p.qual, 'NULL')),
          ' | '
          ORDER BY p.policyname
        ),
        'NONE'
      )
    ) AS details
  FROM pg_catalog.pg_policies p
  WHERE p.schemaname = 'public' AND p.tablename = 'todo_tombstones'
),

-- 8. Migration 012 RPC functions & EXECUTE ACLs (both 012 RPCs)
audit_012_rpcs AS (
  SELECT
    90 AS sort_order,
    '012_rpc'::text AS check_group,
    e.sig::text AS object_name,
    CASE WHEN p.oid IS NOT NULL THEN 'PRESENT' ELSE 'MISSING' END AS status,
    COALESCE(
      format(
        'owner=%s secdef=%s ret=%s config=%s exec_acl=[%s]',
        pg_catalog.pg_get_userbyid(p.proowner),
        p.prosecdef,
        p.prorettype::regtype,
        COALESCE(array_to_string(p.proconfig, ','), 'NONE'),
        COALESCE(
          (
            SELECT string_agg(
              (CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE COALESCE(r.rolname, a.grantee::text) END) || ':' || a.privilege_type,
              ', '
              ORDER BY (CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE COALESCE(r.rolname, a.grantee::text) END) || ':' || a.privilege_type
            )
            FROM pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
            LEFT JOIN pg_catalog.pg_roles r ON r.oid = a.grantee
          ),
          'NONE'
        )
      ),
      'Function does not exist'
    ) AS details
  FROM (
    VALUES
      ('public.delete_todo_with_tombstone(text)'),
      ('public.clear_completed_todos_with_tombstones()')
  ) AS e(sig)
  LEFT JOIN pg_catalog.pg_proc p
    ON p.oid = pg_catalog.to_regprocedure(e.sig)
)

SELECT check_group, object_name, status, details
FROM (
  SELECT * FROM audit_010_prereqs
  UNION ALL SELECT * FROM audit_010_constraints
  UNION ALL SELECT * FROM audit_010_indexes
  UNION ALL SELECT * FROM audit_010_rls_acls
  UNION ALL SELECT * FROM audit_010_policies
  UNION ALL SELECT * FROM audit_011_prereqs
  UNION ALL SELECT * FROM audit_011_rls_idx
  UNION ALL SELECT * FROM audit_012_table
  UNION ALL SELECT * FROM audit_012_columns
  UNION ALL SELECT * FROM audit_012_constraints
  UNION ALL SELECT * FROM audit_012_index_policy
  UNION ALL SELECT * FROM audit_012_rpcs
) AS consolidated
ORDER BY sort_order, check_group, object_name;
