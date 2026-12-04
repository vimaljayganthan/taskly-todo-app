-- ==============================================================================
-- Taskly - Read-Only Migration 004 Live State & Parity Diagnostic
-- File: scripts/migration_004_live_state_diagnostic.sql
-- Reference:
--   - scripts/004_streak_reset_and_carry_forward.sql
--   - scripts/003_habit_streaks_schema.sql
--   - scripts/002_smart_lists_schema.sql
-- ==============================================================================
-- Target Staging Project: dhuxdiqtxdogsmdbgpzd (verify connection target manually)
-- Production Ref (FORBIDDEN): liucmamlownxfshnaxtc
--
-- Strict Read-Only Guarantees:
--   1. Contains SELECT / CTE catalog queries ONLY (zero DDL, DML, or mutations).
--   2. Inspects existing data safely via to_jsonb() and pure regex/arithmetic
--      calendar validation (never calls unsafe ::DATE casts on unvalidated text).
--   3. Verifies Migration 002 & 003 prerequisites, all 5 Migration 004 objects
--      (columns, validated CHECK constraints, partial index), duplicate/conflict
--      risks, RLS/policies/table ACLs, trigger & function security properties,
--      and existing data compatibility.
--   4. Outputs section, object_name, expected_state, actual_state,
--      definition_state (MATCH/MISSING/CONFLICT/WARNING), and status
--      (PASS/FAIL/WARNING), plus overall classification:
--      FULLY APPLIED | PARTIALLY APPLIED | CONFLICTING | NOT APPLIED.
-- ==============================================================================

WITH
pub_nsp AS (
  SELECT oid AS nsp_oid
  FROM pg_catalog.pg_namespace
  WHERE nspname = 'public'
),

-- ----------------------------------------------------------------------------
-- 1. Migration 002 & 003 Prerequisites (Tables, UQ, Columns, Function, Trigger)
-- ----------------------------------------------------------------------------
prereq_tables_list(table_name) AS (
  VALUES
    ('smart_routines'),
    ('smart_routine_completions'),
    ('smart_routine_reports'),
    ('smart_routine_settings')
),
prereq_table_checks AS (
  SELECT
    '1_PREREQ_TABLE'::text AS section,
    'public.' || pt.table_name AS object_name,
    'ordinary table (relkind=r) in public schema'::text AS expected_state,
    CASE WHEN c.oid IS NULL THEN 'MISSING' ELSE format('exists oid=%s owner=%s', c.oid, pg_catalog.pg_get_userbyid(c.relowner)) END AS actual_state,
    CASE WHEN c.oid IS NULL THEN 'MISSING' ELSE 'MATCH' END AS definition_state,
    CASE WHEN c.oid IS NULL THEN 'FAIL' ELSE 'PASS' END AS status
  FROM prereq_tables_list pt
  CROSS JOIN pub_nsp pn
  LEFT JOIN pg_catalog.pg_class c
    ON c.relnamespace = pn.nsp_oid
   AND c.relname = pt.table_name
   AND c.relkind = 'r'
),
prereq_uq_raw AS (
  SELECT
    con.oid AS con_oid,
    con.conname,
    con.convalidated,
    ARRAY(
      SELECT a.attname
      FROM pg_catalog.unnest(con.conkey) AS k(attnum)
      JOIN pg_catalog.pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
      ORDER BY a.attname
    ) AS sorted_cols
  FROM pg_catalog.pg_constraint con
  JOIN pg_catalog.pg_class t ON t.oid = con.conrelid
  CROSS JOIN pub_nsp pn
  WHERE t.relnamespace = pn.nsp_oid
    AND t.relname = 'smart_routine_completions'
    AND t.relkind = 'r'
    AND con.contype = 'u'
    AND con.conname = 'uq_smart_completions_user_routine_date'
),
prereq_uq_checks AS (
  SELECT
    '1_PREREQ_CONSTRAINT'::text AS section,
    'public.smart_routine_completions.uq_smart_completions_user_routine_date'::text AS object_name,
    'UNIQUE (date, routine_id, user_id) validated=true'::text AS expected_state,
    CASE
      WHEN NOT EXISTS (SELECT 1 FROM prereq_uq_raw) THEN 'MISSING'
      ELSE (SELECT format('validated=%s cols=%s', convalidated, sorted_cols::text) FROM prereq_uq_raw LIMIT 1)
    END AS actual_state,
    CASE
      WHEN NOT EXISTS (SELECT 1 FROM prereq_uq_raw) THEN 'MISSING'
      WHEN EXISTS (
        SELECT 1 FROM prereq_uq_raw
        WHERE convalidated IS DISTINCT FROM true
           OR sorted_cols IS DISTINCT FROM ARRAY['date', 'routine_id', 'user_id']::name[]
      ) THEN 'CONFLICT'
      ELSE 'MATCH'
    END AS definition_state,
    CASE
      WHEN NOT EXISTS (SELECT 1 FROM prereq_uq_raw) THEN 'FAIL'
      WHEN EXISTS (
        SELECT 1 FROM prereq_uq_raw
        WHERE convalidated IS DISTINCT FROM true
           OR sorted_cols IS DISTINCT FROM ARRAY['date', 'routine_id', 'user_id']::name[]
      ) THEN 'FAIL'
      ELSE 'PASS'
    END AS status
),
expected_prereq_cols(table_name, column_name, exp_type, exp_max_len, exp_nullable, exp_default_norm) AS (
  VALUES
    ('smart_routine_completions', 'user_id',             'uuid',              NULL::integer, 'NO',  NULL),
    ('smart_routine_completions', 'date',                'character varying', 10,            'NO',  NULL),
    ('smart_routine_completions', 'status',              'character varying', 20,            'NO',  '''pending'''),
    ('smart_routine_completions', 'postponed_to',        'date',              NULL::integer, 'YES', NULL),
    ('smart_routine_completions', 'cancellation_reason', 'character varying', 100,           'YES', NULL),
    ('smart_routine_completions', 'updated_at',          'timestamptz',       NULL::integer, 'YES', NULL),
    ('smart_routine_reports',     'eligible_count',      'integer',           NULL::integer, 'NO',  '0'),
    ('smart_routine_reports',     'postponed_count',     'integer',           NULL::integer, 'NO',  '0'),
    ('smart_routine_reports',     'cancelled_count',     'integer',           NULL::integer, 'NO',  '0'),
    ('smart_routine_reports',     'postponed_routines',  'jsonb',             NULL::integer, 'NO',  '''[]'''),
    ('smart_routine_reports',     'cancelled_routines',  'jsonb',             NULL::integer, 'NO',  '''[]'''),
    ('smart_routine_reports',     'is_streak_qualified', 'boolean',           NULL::integer, 'NO',  'false'),
    ('smart_routine_settings',    'streak_threshold',    'integer',           NULL::integer, 'NO',  '80')
),
prereq_col_raw AS (
  SELECT
    epc.*,
    c.data_type,
    c.udt_name,
    c.character_maximum_length,
    c.is_nullable,
    regexp_replace(
      regexp_replace(lower(c.column_default), '::(character varying|varchar|text|jsonb|date|timestamp with time zone)', '', 'g'),
      '\s+', '', 'g'
    ) AS actual_default_norm
  FROM expected_prereq_cols epc
  LEFT JOIN information_schema.columns c
    ON c.table_schema = 'public'
   AND c.table_name = epc.table_name
   AND c.column_name = epc.column_name
),
prereq_col_checks AS (
  SELECT
    '1_PREREQ_COLUMN'::text AS section,
    'public.' || table_name || '.' || column_name AS object_name,
    format(
      'type=%s%s nullable=%s default=%s',
      exp_type,
      COALESCE('(' || exp_max_len || ')', ''),
      exp_nullable,
      COALESCE(exp_default_norm, 'NULL')
    ) AS expected_state,
    CASE
      WHEN data_type IS NULL THEN 'MISSING'
      ELSE format(
        'type=%s(udt=%s)%s nullable=%s default=%s',
        data_type,
        udt_name,
        COALESCE('(' || character_maximum_length || ')', ''),
        is_nullable,
        COALESCE(actual_default_norm, 'NULL')
      )
    END AS actual_state,
    CASE
      WHEN data_type IS NULL THEN 'MISSING'
      WHEN (exp_type IN ('timestamptz', 'uuid') AND udt_name IS DISTINCT FROM exp_type)
        OR (exp_type NOT IN ('timestamptz', 'uuid') AND data_type IS DISTINCT FROM exp_type)
        OR (exp_max_len IS NOT NULL AND character_maximum_length IS DISTINCT FROM exp_max_len)
        OR is_nullable IS DISTINCT FROM exp_nullable
        OR (exp_default_norm IS NOT NULL AND actual_default_norm IS DISTINCT FROM exp_default_norm)
        OR (exp_default_norm IS NULL AND actual_default_norm IS NOT NULL AND actual_default_norm <> 'null')
        THEN 'CONFLICT'
      ELSE 'MATCH'
    END AS definition_state,
    CASE
      WHEN data_type IS NULL THEN 'FAIL'
      WHEN (exp_type IN ('timestamptz', 'uuid') AND udt_name IS DISTINCT FROM exp_type)
        OR (exp_type NOT IN ('timestamptz', 'uuid') AND data_type IS DISTINCT FROM exp_type)
        OR (exp_max_len IS NOT NULL AND character_maximum_length IS DISTINCT FROM exp_max_len)
        OR is_nullable IS DISTINCT FROM exp_nullable
        OR (exp_default_norm IS NOT NULL AND actual_default_norm IS DISTINCT FROM exp_default_norm)
        OR (exp_default_norm IS NULL AND actual_default_norm IS NOT NULL AND actual_default_norm <> 'null')
        THEN 'FAIL'
      ELSE 'PASS'
    END AS status
  FROM prereq_col_raw
),
prereq_fn_raw AS (
  SELECT
    p.oid,
    p.pronargs,
    p.prorettype,
    p.prosecdef,
    p.proconfig,
    pg_catalog.pg_get_userbyid(p.proowner) AS owner_name,
    regexp_replace(lower(regexp_replace(p.prosrc, '--[^\n]*', '', 'g')), '\s+', '', 'g') AS norm_body,
    'beginiftg_op=''insert''thenifnew.status=''completed''thennew.completed:=true;elsifnew.statusin(''postponed'',''cancelled'')thennew.completed:=false;elsifnew.completed=trueand(new.statusisnullornew.status=''pending'')thennew.status:=''completed'';elsenew.completed:=false;endif;elsiftg_op=''update''thenifnew.statusisdistinctfromold.statusthennew.completed:=(new.status=''completed'');elsifnew.completedisdistinctfromold.completedthenifnew.completed=truethennew.status:=''completed'';elsifnew.status=''completed''thennew.status:=''pending'';endif;elseifnew.status=''completed''andnew.completed=falsethennew.completed:=true;elsifnew.statusin(''pending'',''postponed'',''cancelled'')andnew.completed=truethennew.completed:=false;endif;endif;endif;iftg_op=''update''thennew.updated_at:=now();endif;returnnew;end;'::text AS exp_body,
    ARRAY(
      SELECT DISTINCT
        (CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE r.rolname END) || ':' || a.privilege_type
      FROM pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
      LEFT JOIN pg_catalog.pg_roles r ON r.oid = a.grantee
      WHERE a.privilege_type = 'EXECUTE'
        AND (a.grantee = 0 OR r.rolname IN ('anon', 'authenticated'))
      ORDER BY 1
    ) AS bad_exec_grants
  FROM pg_catalog.pg_proc p
  CROSS JOIN pub_nsp pn
  WHERE p.pronamespace = pn.nsp_oid
    AND p.proname = 'fn_sync_smart_completion_status'
),
prereq_fn_check AS (
  SELECT
    '1_PREREQ_FUNCTION'::text AS section,
    'public.fn_sync_smart_completion_status()'::text AS object_name,
    'count=1 nargs=0 returns=trigger secdef=false search_path="pg_catalog, pg_temp" exact_body bad_exec=[]'::text AS expected_state,
    CASE
      WHEN (SELECT COUNT(*) FROM prereq_fn_raw) = 0 THEN 'MISSING'
      WHEN (SELECT COUNT(*) FROM prereq_fn_raw) > 1 THEN format('OVERLOADED count=%s', (SELECT COUNT(*) FROM prereq_fn_raw))
      ELSE (
        SELECT format(
          'count=1 owner=%s nargs=%s returns=%s secdef=%s proconfig=%s body_match=%s bad_exec=%s',
          owner_name, pronargs, prorettype::regtype::text, prosecdef,
          COALESCE(proconfig::text, 'NULL'), (norm_body = exp_body), COALESCE(bad_exec_grants::text, '{}')
        )
        FROM prereq_fn_raw LIMIT 1
      )
    END AS actual_state,
    CASE
      WHEN (SELECT COUNT(*) FROM prereq_fn_raw) = 0 THEN 'MISSING'
      WHEN (SELECT COUNT(*) FROM prereq_fn_raw) > 1 THEN 'CONFLICT'
      WHEN EXISTS (
        SELECT 1 FROM prereq_fn_raw
        WHERE pronargs IS DISTINCT FROM 0
           OR prorettype IS DISTINCT FROM 'trigger'::regtype
           OR prosecdef IS DISTINCT FROM false
           OR proconfig IS NULL
           OR NOT ('search_path=pg_catalog, pg_temp' = ANY(proconfig))
           OR norm_body IS DISTINCT FROM exp_body
           OR COALESCE(array_length(bad_exec_grants, 1), 0) > 0
      ) THEN 'CONFLICT'
      ELSE 'MATCH'
    END AS definition_state,
    CASE
      WHEN (SELECT COUNT(*) FROM prereq_fn_raw) = 0 THEN 'FAIL'
      WHEN (SELECT COUNT(*) FROM prereq_fn_raw) > 1 THEN 'FAIL'
      WHEN EXISTS (
        SELECT 1 FROM prereq_fn_raw
        WHERE pronargs IS DISTINCT FROM 0
           OR prorettype IS DISTINCT FROM 'trigger'::regtype
           OR prosecdef IS DISTINCT FROM false
           OR proconfig IS NULL
           OR NOT ('search_path=pg_catalog, pg_temp' = ANY(proconfig))
           OR norm_body IS DISTINCT FROM exp_body
           OR COALESCE(array_length(bad_exec_grants, 1), 0) > 0
      ) THEN 'FAIL'
      ELSE 'PASS'
    END AS status
),
prereq_trg_raw AS (
  SELECT
    cl.relname AS table_name,
    tr.tgenabled,
    p.proname AS func_name,
    pg_catalog.pg_get_triggerdef(tr.oid, true) AS trg_def
  FROM pg_catalog.pg_trigger tr
  JOIN pg_catalog.pg_class cl ON cl.oid = tr.tgrelid
  CROSS JOIN pub_nsp pn
  JOIN pg_catalog.pg_proc p ON p.oid = tr.tgfoid
  WHERE cl.relnamespace = pn.nsp_oid
    AND tr.tgname = 'trg_sync_smart_completion_status'
    AND NOT tr.tgisinternal
),
prereq_trg_check AS (
  SELECT
    '1_PREREQ_TRIGGER'::text AS section,
    'trg_sync_smart_completion_status'::text AS object_name,
    'table=smart_routine_completions enabled=O func=fn_sync_smart_completion_status BEFORE INSERT OR UPDATE FOR EACH ROW'::text AS expected_state,
    CASE
      WHEN NOT EXISTS (SELECT 1 FROM prereq_trg_raw) THEN 'MISSING'
      ELSE (
        SELECT string_agg(
          format('table=%s enabled=%s func=%s def=%s', table_name, tgenabled, func_name, trg_def),
          ' | '
        )
        FROM prereq_trg_raw
      )
    END AS actual_state,
    CASE
      WHEN NOT EXISTS (SELECT 1 FROM prereq_trg_raw) THEN 'MISSING'
      WHEN (SELECT COUNT(*) FROM prereq_trg_raw) <> 1
        OR EXISTS (
          SELECT 1 FROM prereq_trg_raw
          WHERE table_name IS DISTINCT FROM 'smart_routine_completions'
             OR tgenabled IS DISTINCT FROM 'O'
             OR func_name IS DISTINCT FROM 'fn_sync_smart_completion_status'
             OR trg_def !~* 'BEFORE INSERT OR UPDATE'
             OR trg_def !~* 'FOR EACH ROW'
        ) THEN 'CONFLICT'
      ELSE 'MATCH'
    END AS definition_state,
    CASE
      WHEN NOT EXISTS (SELECT 1 FROM prereq_trg_raw) THEN 'FAIL'
      WHEN (SELECT COUNT(*) FROM prereq_trg_raw) <> 1
        OR EXISTS (
          SELECT 1 FROM prereq_trg_raw
          WHERE table_name IS DISTINCT FROM 'smart_routine_completions'
             OR tgenabled IS DISTINCT FROM 'O'
             OR func_name IS DISTINCT FROM 'fn_sync_smart_completion_status'
             OR trg_def !~* 'BEFORE INSERT OR UPDATE'
             OR trg_def !~* 'FOR EACH ROW'
        ) THEN 'FAIL'
      ELSE 'PASS'
    END AS status
),

-- ----------------------------------------------------------------------------
-- 2. Expected Migration 004 Columns (2 columns)
-- ----------------------------------------------------------------------------
expected_m004_cols(table_name, column_name, exp_udt, exp_nullable, exp_default_norm) AS (
  VALUES
    ('smart_routine_settings',    'streak_reset_at', 'timestamptz', 'YES', NULL),
    ('smart_routine_completions', 'original_date',   'date',        'YES', NULL)
),
m004_col_raw AS (
  SELECT
    ec.*,
    c.data_type,
    c.udt_name,
    c.is_nullable,
    regexp_replace(
      regexp_replace(lower(c.column_default), '::(character varying|varchar|text|jsonb|date|timestamp with time zone)', '', 'g'),
      '\s+', '', 'g'
    ) AS actual_default_norm
  FROM expected_m004_cols ec
  LEFT JOIN information_schema.columns c
    ON c.table_schema = 'public'
   AND c.table_name = ec.table_name
   AND c.column_name = ec.column_name
),
m004_col_checks AS (
  SELECT
    '2_M004_COLUMN'::text AS section,
    'public.' || table_name || '.' || column_name AS object_name,
    format('udt=%s nullable=%s default=%s', exp_udt, exp_nullable, COALESCE(exp_default_norm, 'NULL')) AS expected_state,
    CASE
      WHEN data_type IS NULL THEN 'MISSING'
      ELSE format('type=%s(udt=%s) nullable=%s default=%s', data_type, udt_name, is_nullable, COALESCE(actual_default_norm, 'NULL'))
    END AS actual_state,
    CASE
      WHEN data_type IS NULL THEN 'MISSING'
      WHEN udt_name IS DISTINCT FROM exp_udt
        OR is_nullable IS DISTINCT FROM exp_nullable
        OR (actual_default_norm IS NOT NULL AND actual_default_norm <> 'null')
        THEN 'CONFLICT'
      ELSE 'MATCH'
    END AS definition_state,
    CASE
      WHEN data_type IS NULL THEN 'WARNING'
      WHEN udt_name IS DISTINCT FROM exp_udt
        OR is_nullable IS DISTINCT FROM exp_nullable
        OR (actual_default_norm IS NOT NULL AND actual_default_norm <> 'null')
        THEN 'FAIL'
      ELSE 'PASS'
    END AS status
  FROM m004_col_raw
),

-- ----------------------------------------------------------------------------
-- 3. Expected Migration 004 CHECK Constraints + Conflict/Duplicate Detection
-- ----------------------------------------------------------------------------
m004_date_iso_raw AS (
  SELECT
    con.oid AS con_oid,
    con.convalidated,
    pg_catalog.pg_get_constraintdef(con.oid, true) AS con_def
  FROM pg_catalog.pg_constraint con
  JOIN pg_catalog.pg_class t ON t.oid = con.conrelid
  CROSS JOIN pub_nsp pn
  WHERE t.relnamespace = pn.nsp_oid
    AND t.relname = 'smart_routine_completions'
    AND t.relkind = 'r'
    AND con.contype = 'c'
    AND con.conname = 'chk_smart_completions_date_iso'
),
m004_orig_date_raw AS (
  SELECT
    con.oid AS con_oid,
    con.convalidated,
    pg_catalog.pg_get_constraintdef(con.oid, true) AS con_def
  FROM pg_catalog.pg_constraint con
  JOIN pg_catalog.pg_class t ON t.oid = con.conrelid
  CROSS JOIN pub_nsp pn
  WHERE t.relnamespace = pn.nsp_oid
    AND t.relname = 'smart_routine_completions'
    AND t.relkind = 'r'
    AND con.contype = 'c'
    AND con.conname = 'chk_smart_completions_orig_date_valid'
),
m004_constraint_checks AS (
  SELECT
    '3_M004_CONSTRAINT'::text AS section,
    'public.smart_routine_completions.chk_smart_completions_date_iso'::text AS object_name,
    'VALIDATED CHECK (date ~ ''^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$'')'::text AS expected_state,
    CASE
      WHEN NOT EXISTS (SELECT 1 FROM m004_date_iso_raw) THEN 'MISSING'
      ELSE (SELECT format('validated=%s def=%s', convalidated, con_def) FROM m004_date_iso_raw LIMIT 1)
    END AS actual_state,
    CASE
      WHEN NOT EXISTS (SELECT 1 FROM m004_date_iso_raw) THEN 'MISSING'
      WHEN EXISTS (
        SELECT 1 FROM m004_date_iso_raw
        WHERE convalidated IS DISTINCT FROM true
           OR position('^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$' IN con_def) = 0
           OR con_def !~* 'date'
      ) THEN 'CONFLICT'
      ELSE 'MATCH'
    END AS definition_state,
    CASE
      WHEN NOT EXISTS (SELECT 1 FROM m004_date_iso_raw) THEN 'WARNING'
      WHEN EXISTS (
        SELECT 1 FROM m004_date_iso_raw
        WHERE convalidated IS DISTINCT FROM true
           OR position('^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$' IN con_def) = 0
           OR con_def !~* 'date'
      ) THEN 'FAIL'
      ELSE 'PASS'
    END AS status
  UNION ALL
  SELECT
    '3_M004_CONSTRAINT'::text,
    'public.smart_routine_completions.chk_smart_completions_orig_date_valid'::text,
    'VALIDATED CHECK (original_date IS NULL OR original_date <= CASE WHEN ISO date THEN date::DATE ELSE NULL END)'::text,
    CASE
      WHEN NOT EXISTS (SELECT 1 FROM m004_orig_date_raw) THEN 'MISSING'
      ELSE (SELECT format('validated=%s def=%s', convalidated, con_def) FROM m004_orig_date_raw LIMIT 1)
    END,
    CASE
      WHEN NOT EXISTS (SELECT 1 FROM m004_orig_date_raw) THEN 'MISSING'
      WHEN EXISTS (
        SELECT 1 FROM m004_orig_date_raw
        WHERE convalidated IS DISTINCT FROM true
           OR con_def !~* 'original_date\s+is\s+null'
           OR con_def !~* 'original_date\s*<='
           OR con_def !~* '\bcase\b.*\bwhen\b'
           OR position('^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$' IN con_def) = 0
      ) THEN 'CONFLICT'
      ELSE 'MATCH'
    END,
    CASE
      WHEN NOT EXISTS (SELECT 1 FROM m004_orig_date_raw) THEN 'WARNING'
      WHEN EXISTS (
        SELECT 1 FROM m004_orig_date_raw
        WHERE convalidated IS DISTINCT FROM true
           OR con_def !~* 'original_date\s+is\s+null'
           OR con_def !~* 'original_date\s*<='
           OR con_def !~* '\bcase\b.*\bwhen\b'
           OR position('^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$' IN con_def) = 0
      ) THEN 'FAIL'
      ELSE 'PASS'
    END
  UNION ALL
  -- Detect any unexpected CHECK constraint referencing original_date / streak_reset_at under another name
  SELECT
    '3_M004_CONSTRAINT_UNEXPECTED'::text,
    'public.' || t.relname || '.' || con.conname,
    '0 conflicting/duplicate constraints referencing original_date, date regex, or streak_reset_at'::text,
    format('validated=%s def=%s', con.convalidated, pg_catalog.pg_get_constraintdef(con.oid, true)),
    'CONFLICT'::text,
    'FAIL'::text
  FROM pg_catalog.pg_constraint con
  JOIN pg_catalog.pg_class t ON t.oid = con.conrelid
  CROSS JOIN pub_nsp pn
  WHERE t.relnamespace = pn.nsp_oid
    AND t.relname IN ('smart_routine_completions', 'smart_routine_settings')
    AND t.relkind = 'r'
    AND con.contype = 'c'
    AND con.conname NOT IN (
      'chk_smart_completions_status',
      'chk_smart_completions_date_iso',
      'chk_smart_completions_orig_date_valid',
      'chk_smart_settings_streak_threshold'
    )
    AND (
      pg_catalog.pg_get_constraintdef(con.oid, true) ~* '(original_date|streak_reset_at)'
      OR (t.relname = 'smart_routine_completions' AND pg_catalog.pg_get_constraintdef(con.oid, true) ~* '\bdate\b')
    )
),

-- ----------------------------------------------------------------------------
-- 4. Expected Migration 004 Partial Index + Duplicate Index Detection
-- ----------------------------------------------------------------------------
m004_idx_raw AS (
  SELECT
    c.oid AS idx_oid,
    t.relname AS actual_table,
    pg_catalog.pg_get_userbyid(c.relowner) AS idx_owner,
    i.indisvalid,
    i.indisready,
    (i.indexprs IS NOT NULL) AS has_expr,
    (i.indpred IS NOT NULL) AS has_pred,
    pg_catalog.pg_get_expr(i.indpred, i.indrelid, true) AS pred_expr,
    i.indnkeyatts::int AS nkeyatts,
    i.indnatts::int AS natts,
    ARRAY(
      SELECT a.attname
      FROM pg_catalog.unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord)
      LEFT JOIN pg_catalog.pg_attribute a
        ON a.attrelid = i.indrelid AND a.attnum = k.attnum AND NOT a.attisdropped
      ORDER BY k.ord
    ) AS actual_cols,
    ARRAY(
      SELECT ((k.opt & 1) = 1)
      FROM pg_catalog.unnest(i.indoption) WITH ORDINALITY AS k(opt, ord)
      ORDER BY k.ord
    ) AS actual_desc
  FROM pg_catalog.pg_class c
  CROSS JOIN pub_nsp pn
  LEFT JOIN pg_catalog.pg_index i ON i.indexrelid = c.oid
  LEFT JOIN pg_catalog.pg_class t ON t.oid = i.indrelid
  WHERE c.relnamespace = pn.nsp_oid
    AND c.relname = 'idx_smart_completions_user_original_date'
    AND c.relkind = 'i'
),
m004_idx_dup AS (
  SELECT
    c.relname AS idx_name,
    pg_catalog.pg_get_indexdef(c.oid) AS idx_def
  FROM pg_catalog.pg_index i
  JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
  JOIN pg_catalog.pg_class t ON t.oid = i.indrelid
  CROSS JOIN pub_nsp pn
  WHERE t.relnamespace = pn.nsp_oid
    AND t.relname = 'smart_routine_completions'
    AND c.relname <> 'idx_smart_completions_user_original_date'
    AND EXISTS (
      SELECT 1
      FROM pg_catalog.unnest(i.indkey) AS k(attnum)
      JOIN pg_catalog.pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
      WHERE a.attname = 'original_date'
    )
),
m004_index_checks AS (
  SELECT
    '4_M004_INDEX'::text AS section,
    'public.idx_smart_completions_user_original_date'::text AS object_name,
    'table=smart_routine_completions valid=true ready=true expr=false pred=(original_date IS NOT NULL) cols=[user_id,original_date] desc=[false,false]'::text AS expected_state,
    CASE
      WHEN NOT EXISTS (SELECT 1 FROM m004_idx_raw) THEN 'MISSING'
      ELSE (
        SELECT format(
          'table=%s owner=%s valid=%s ready=%s expr=%s pred=%s(%s) nkey=%s natts=%s cols=%s desc=%s',
          actual_table, idx_owner, indisvalid, indisready, has_expr, has_pred,
          COALESCE(pred_expr, 'NULL'), nkeyatts, natts, actual_cols, actual_desc
        )
        FROM m004_idx_raw LIMIT 1
      )
    END AS actual_state,
    CASE
      WHEN NOT EXISTS (SELECT 1 FROM m004_idx_raw) THEN 'MISSING'
      WHEN EXISTS (
        SELECT 1 FROM m004_idx_raw
        WHERE actual_table IS DISTINCT FROM 'smart_routine_completions'
           OR indisvalid IS DISTINCT FROM true
           OR indisready IS DISTINCT FROM true
           OR has_expr IS DISTINCT FROM false
           OR has_pred IS DISTINCT FROM true
           OR regexp_replace(lower(COALESCE(pred_expr, '')), '[\s()]', '', 'g') IS DISTINCT FROM 'original_dateisnotnull'
           OR nkeyatts IS DISTINCT FROM 2
           OR natts IS DISTINCT FROM 2
           OR actual_cols IS DISTINCT FROM ARRAY['user_id', 'original_date']::name[]
           OR actual_desc IS DISTINCT FROM ARRAY[false, false]::boolean[]
      ) THEN 'CONFLICT'
      ELSE 'MATCH'
    END AS definition_state,
    CASE
      WHEN NOT EXISTS (SELECT 1 FROM m004_idx_raw) THEN 'WARNING'
      WHEN EXISTS (
        SELECT 1 FROM m004_idx_raw
        WHERE actual_table IS DISTINCT FROM 'smart_routine_completions'
           OR indisvalid IS DISTINCT FROM true
           OR indisready IS DISTINCT FROM true
           OR has_expr IS DISTINCT FROM false
           OR has_pred IS DISTINCT FROM true
           OR regexp_replace(lower(COALESCE(pred_expr, '')), '[\s()]', '', 'g') IS DISTINCT FROM 'original_dateisnotnull'
           OR nkeyatts IS DISTINCT FROM 2
           OR natts IS DISTINCT FROM 2
           OR actual_cols IS DISTINCT FROM ARRAY['user_id', 'original_date']::name[]
           OR actual_desc IS DISTINCT FROM ARRAY[false, false]::boolean[]
      ) THEN 'FAIL'
      ELSE 'PASS'
    END AS status
  UNION ALL
  SELECT
    '4_M004_INDEX_DUPLICATE'::text,
    'public.' || idx_name,
    '0 duplicate/extra indexes on smart_routine_completions(original_date)'::text,
    idx_def,
    'CONFLICT'::text,
    'FAIL'::text
  FROM m004_idx_dup
),

-- ----------------------------------------------------------------------------
-- 5. RLS, Exact Table ACLs & Policies across All 4 Smart Lists Tables
-- ----------------------------------------------------------------------------
rls_acl_raw AS (
  SELECT
    pt.table_name,
    c.oid AS tbl_oid,
    c.relrowsecurity,
    c.relforcerowsecurity,
    (SELECT COUNT(*) FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = pt.table_name) AS pol_count,
    (
      SELECT ARRAY_AGG(DISTINCT a.privilege_type ORDER BY a.privilege_type)
      FROM pg_catalog.aclexplode(COALESCE(c.relacl, pg_catalog.acldefault('r', c.relowner))) a
      JOIN pg_catalog.pg_roles r ON r.oid = a.grantee
      WHERE r.rolname = 'authenticated'
    ) AS auth_privs,
    (
      SELECT COUNT(*)
      FROM pg_catalog.aclexplode(COALESCE(c.relacl, pg_catalog.acldefault('r', c.relowner))) a
      JOIN pg_catalog.pg_roles r ON r.oid = a.grantee
      WHERE r.rolname = 'authenticated' AND a.is_grantable = true
    ) AS auth_grantable,
    (
      SELECT COUNT(*)
      FROM pg_catalog.aclexplode(COALESCE(c.relacl, pg_catalog.acldefault('r', c.relowner))) a
      LEFT JOIN pg_catalog.pg_roles r ON r.oid = a.grantee
      WHERE a.grantee = 0 OR r.rolname = 'anon'
    ) AS unauth_acl_privs,
    (
      SELECT COUNT(*)
      FROM information_schema.role_table_grants rtg
      WHERE rtg.table_schema = 'public'
        AND rtg.table_name = pt.table_name
        AND rtg.grantee IN ('anon', 'PUBLIC')
    ) AS unauth_info_privs
  FROM prereq_tables_list pt
  CROSS JOIN pub_nsp pn
  LEFT JOIN pg_catalog.pg_class c
    ON c.relnamespace = pn.nsp_oid
   AND c.relname = pt.table_name
   AND c.relkind = 'r'
),
rls_acl_checks AS (
  SELECT
    '5_RLS_AND_ACL'::text AS section,
    'public.' || table_name AS object_name,
    'rls=true forced=false policies=4 auth=[DELETE,INSERT,SELECT,UPDATE] grantable=0 anon_public=0'::text AS expected_state,
    CASE
      WHEN tbl_oid IS NULL THEN 'TABLE MISSING'
      ELSE format(
        'rls=%s forced=%s policies=%s auth=%s grantable=%s anon_public_acl=%s anon_public_info=%s',
        relrowsecurity, relforcerowsecurity, pol_count,
        COALESCE(auth_privs::text, '{}'), auth_grantable, unauth_acl_privs, unauth_info_privs
      )
    END AS actual_state,
    CASE
      WHEN tbl_oid IS NULL THEN 'MISSING'
      WHEN relrowsecurity IS DISTINCT FROM true
        OR relforcerowsecurity IS DISTINCT FROM false
        OR pol_count IS DISTINCT FROM 4
        OR auth_privs IS DISTINCT FROM ARRAY['DELETE', 'INSERT', 'SELECT', 'UPDATE']::TEXT[]
        OR auth_grantable > 0
        OR unauth_acl_privs > 0
        OR unauth_info_privs > 0
        THEN 'CONFLICT'
      ELSE 'MATCH'
    END AS definition_state,
    CASE
      WHEN tbl_oid IS NULL THEN 'FAIL'
      WHEN relrowsecurity IS DISTINCT FROM true
        OR relforcerowsecurity IS DISTINCT FROM false
        OR pol_count IS DISTINCT FROM 4
        OR auth_privs IS DISTINCT FROM ARRAY['DELETE', 'INSERT', 'SELECT', 'UPDATE']::TEXT[]
        OR auth_grantable > 0
        OR unauth_acl_privs > 0
        OR unauth_info_privs > 0
        THEN 'FAIL'
      ELSE 'PASS'
    END AS status
  FROM rls_acl_raw
),
expected_policies(table_name, policy_name, cmd, check_qual, check_with_check) AS (
  VALUES
    ('smart_routines',            'smart_routines_select_policy',    'SELECT', true,  false),
    ('smart_routines',            'smart_routines_insert_policy',    'INSERT', false, true),
    ('smart_routines',            'smart_routines_update_policy',    'UPDATE', true,  true),
    ('smart_routines',            'smart_routines_delete_policy',    'DELETE', true,  false),
    ('smart_routine_completions', 'smart_completions_select_policy', 'SELECT', true,  false),
    ('smart_routine_completions', 'smart_completions_insert_policy', 'INSERT', false, true),
    ('smart_routine_completions', 'smart_completions_update_policy', 'UPDATE', true,  true),
    ('smart_routine_completions', 'smart_completions_delete_policy', 'DELETE', true,  false),
    ('smart_routine_reports',     'smart_reports_select_policy',     'SELECT', true,  false),
    ('smart_routine_reports',     'smart_reports_insert_policy',     'INSERT', false, true),
    ('smart_routine_reports',     'smart_reports_update_policy',     'UPDATE', true,  true),
    ('smart_routine_reports',     'smart_reports_delete_policy',     'DELETE', true,  false),
    ('smart_routine_settings',    'smart_settings_select_policy',    'SELECT', true,  false),
    ('smart_routine_settings',    'smart_settings_insert_policy',    'INSERT', false, true),
    ('smart_routine_settings',    'smart_settings_update_policy',    'UPDATE', true,  true),
    ('smart_routine_settings',    'smart_settings_delete_policy',    'DELETE', true,  false)
),
policy_checks AS (
  SELECT
    '6_POLICY'::text AS section,
    ep.table_name || '.' || ep.policy_name AS object_name,
    format('cmd=%s PERMISSIVE roles={authenticated} auth.uid()=user_id', ep.cmd) AS expected_state,
    CASE
      WHEN p.policyname IS NULL THEN 'MISSING'
      ELSE format(
        'cmd=%s %s roles=%s qual=%s with_check=%s',
        p.cmd, p.permissive, p.roles::text, COALESCE(p.qual, 'NULL'), COALESCE(p.with_check, 'NULL')
      )
    END AS actual_state,
    CASE
      WHEN p.policyname IS NULL THEN 'MISSING'
      WHEN p.cmd IS DISTINCT FROM ep.cmd
        OR p.permissive IS DISTINCT FROM 'PERMISSIVE'
        OR p.roles IS DISTINCT FROM ARRAY['authenticated'::name]
        OR (ep.check_qual AND (p.qual IS NULL OR regexp_replace(lower(p.qual), '["\s]', '', 'g') !~ '^(\(+auth\.uid\(\)=user_id\)+|\(+user_id=auth\.uid\(\)\)+)$'))
        OR (NOT ep.check_qual AND p.qual IS NOT NULL)
        OR (ep.check_with_check AND (p.with_check IS NULL OR regexp_replace(lower(p.with_check), '["\s]', '', 'g') !~ '^(\(+auth\.uid\(\)=user_id\)+|\(+user_id=auth\.uid\(\)\)+)$'))
        OR (NOT ep.check_with_check AND p.with_check IS NOT NULL)
        THEN 'CONFLICT'
      ELSE 'MATCH'
    END AS definition_state,
    CASE
      WHEN p.policyname IS NULL THEN 'FAIL'
      WHEN p.cmd IS DISTINCT FROM ep.cmd
        OR p.permissive IS DISTINCT FROM 'PERMISSIVE'
        OR p.roles IS DISTINCT FROM ARRAY['authenticated'::name]
        OR (ep.check_qual AND (p.qual IS NULL OR regexp_replace(lower(p.qual), '["\s]', '', 'g') !~ '^(\(+auth\.uid\(\)=user_id\)+|\(+user_id=auth\.uid\(\)\)+)$'))
        OR (NOT ep.check_qual AND p.qual IS NOT NULL)
        OR (ep.check_with_check AND (p.with_check IS NULL OR regexp_replace(lower(p.with_check), '["\s]', '', 'g') !~ '^(\(+auth\.uid\(\)=user_id\)+|\(+user_id=auth\.uid\(\)\)+)$'))
        OR (NOT ep.check_with_check AND p.with_check IS NOT NULL)
        THEN 'FAIL'
      ELSE 'PASS'
    END AS status
  FROM expected_policies ep
  LEFT JOIN pg_policies p
    ON p.schemaname = 'public'
   AND p.tablename = ep.table_name
   AND p.policyname = ep.policy_name
  UNION ALL
  SELECT
    '6_POLICY_UNEXPECTED'::text AS section,
    p.tablename || '.' || p.policyname AS object_name,
    '0 unexpected policies'::text AS expected_state,
    format('cmd=%s roles=%s qual=%s', p.cmd, p.roles::text, COALESCE(p.qual, 'NULL')) AS actual_state,
    'CONFLICT'::text AS definition_state,
    'FAIL'::text AS status
  FROM pg_policies p
  WHERE p.schemaname = 'public'
    AND p.tablename IN ('smart_routines', 'smart_routine_completions', 'smart_routine_reports', 'smart_routine_settings')
    AND NOT EXISTS (
      SELECT 1 FROM expected_policies ep
      WHERE ep.table_name = p.tablename AND ep.policy_name = p.policyname
    )
),

-- ----------------------------------------------------------------------------
-- 7. Existing Data Compatibility & Date Validation (Zero Unsafe Date Casts)
-- ----------------------------------------------------------------------------
-- Validates strict ISO pattern AND Gregorian leap-year / days-in-month bounds
-- purely via substring integer arithmetic before any ::DATE cast is attempted.
comp_parsed AS (
  SELECT
    c.id,
    c.date AS raw_date,
    (to_jsonb(c) ->> 'original_date') AS raw_orig_date,
    ((to_jsonb(c) ->> 'carried_forward')::boolean) AS carried_forward,
    (c.date ~ '^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$') AS date_iso_ok,
    CASE
      WHEN c.date ~ '^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$' THEN
        substring(c.date, 9, 2)::int <= (
          CASE
            WHEN substring(c.date, 6, 2)::int IN (4, 6, 9, 11) THEN 30
            WHEN substring(c.date, 6, 2)::int = 2 THEN
              CASE
                WHEN (substring(c.date, 1, 4)::int % 400 = 0
                  OR (substring(c.date, 1, 4)::int % 4 = 0 AND substring(c.date, 1, 4)::int % 100 <> 0))
                THEN 29
                ELSE 28
              END
            ELSE 31
          END
        )
      ELSE false
    END AS date_calendar_ok,
    ((to_jsonb(c) ->> 'original_date') ~ '^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$') AS orig_iso_ok
  FROM public.smart_routine_completions c
),
comp_data_summary AS (
  SELECT
    COUNT(*) AS total_rows,
    COUNT(*) FILTER (WHERE raw_date IS NULL OR NOT date_iso_ok) AS non_iso_dates,
    COUNT(*) FILTER (WHERE date_iso_ok AND NOT date_calendar_ok) AS invalid_calendar_dates,
    COUNT(*) FILTER (WHERE raw_orig_date IS NOT NULL AND NOT orig_iso_ok) AS invalid_orig_dates,
    COUNT(*) FILTER (WHERE date_iso_ok AND orig_iso_ok AND raw_orig_date > raw_date) AS orig_date_gt_date,
    COUNT(*) FILTER (WHERE carried_forward = true AND raw_orig_date IS NULL) AS carried_missing_orig_date
  FROM comp_parsed
),
settings_data_summary AS (
  SELECT
    COUNT(*) AS total_rows,
    COUNT(*) FILTER (WHERE (to_jsonb(s) ->> 'streak_reset_at') IS NOT NULL) AS reset_baseline_rows
  FROM public.smart_routine_settings s
),
data_checks AS (
  SELECT
    '7_DATA_COMPAT'::text AS section,
    'smart_routine_completions.date_validation'::text AS object_name,
    'non_iso=0 invalid_calendar=0'::text AS expected_state,
    format('rows=%s non_iso=%s invalid_calendar=%s', total_rows, non_iso_dates, invalid_calendar_dates) AS actual_state,
    CASE
      WHEN non_iso_dates > 0 OR invalid_calendar_dates > 0 THEN 'CONFLICT'
      ELSE 'MATCH'
    END AS definition_state,
    CASE
      WHEN non_iso_dates > 0 OR invalid_calendar_dates > 0 THEN 'FAIL'
      ELSE 'PASS'
    END AS status
  FROM comp_data_summary
  UNION ALL
  SELECT
    '7_DATA_COMPAT'::text,
    'smart_routine_completions.original_date_consistency'::text,
    'invalid_orig_dates=0 orig_date_gt_date=0'::text,
    format(
      'rows=%s invalid_orig_dates=%s orig_date_gt_date=%s carried_without_orig=%s',
      total_rows, invalid_orig_dates, orig_date_gt_date, carried_missing_orig_date
    ),
    CASE
      WHEN invalid_orig_dates > 0 OR orig_date_gt_date > 0 THEN 'CONFLICT'
      WHEN carried_missing_orig_date > 0 THEN 'WARNING'
      ELSE 'MATCH'
    END,
    CASE
      WHEN invalid_orig_dates > 0 OR orig_date_gt_date > 0 THEN 'FAIL'
      WHEN carried_missing_orig_date > 0 THEN 'WARNING'
      ELSE 'PASS'
    END
  FROM comp_data_summary
  UNION ALL
  SELECT
    '7_DATA_COMPAT'::text,
    'smart_routine_settings.streak_reset_at'::text,
    'valid settings baseline rows'::text,
    format('rows=%s rows_with_streak_reset_at=%s', total_rows, reset_baseline_rows),
    'MATCH'::text,
    'PASS'::text
  FROM settings_data_summary
),

-- ----------------------------------------------------------------------------
-- 8. Combined Results & Overall Migration 004 Classification
-- ----------------------------------------------------------------------------
all_checks AS (
  SELECT * FROM prereq_table_checks
  UNION ALL SELECT * FROM prereq_uq_checks
  UNION ALL SELECT * FROM prereq_col_checks
  UNION ALL SELECT * FROM prereq_fn_check
  UNION ALL SELECT * FROM prereq_trg_check
  UNION ALL SELECT * FROM m004_col_checks
  UNION ALL SELECT * FROM m004_constraint_checks
  UNION ALL SELECT * FROM m004_index_checks
  UNION ALL SELECT * FROM rls_acl_checks
  UNION ALL SELECT * FROM policy_checks
  UNION ALL SELECT * FROM data_checks
),
m004_core AS (
  SELECT * FROM all_checks
  WHERE section IN ('2_M004_COLUMN', '3_M004_CONSTRAINT', '4_M004_INDEX')
),
summary_calc AS (
  SELECT
    (SELECT COUNT(*) FROM m004_core WHERE definition_state = 'MATCH') AS m004_match,
    (SELECT COUNT(*) FROM m004_core WHERE definition_state = 'MISSING') AS m004_missing,
    (SELECT COUNT(*) FROM all_checks WHERE section IN ('2_M004_COLUMN', '3_M004_CONSTRAINT', '3_M004_CONSTRAINT_UNEXPECTED', '4_M004_INDEX', '4_M004_INDEX_DUPLICATE') AND definition_state = 'CONFLICT') AS m004_conflict,
    (SELECT COUNT(*) FROM all_checks WHERE section LIKE '1_PREREQ_%' AND definition_state = 'MISSING') AS prereq_missing,
    (SELECT COUNT(*) FROM all_checks WHERE section LIKE '1_PREREQ_%' AND definition_state = 'CONFLICT') AS prereq_conflict,
    (SELECT COUNT(*) FROM all_checks WHERE section IN ('5_RLS_AND_ACL', '6_POLICY', '6_POLICY_UNEXPECTED') AND status = 'FAIL') AS security_fail,
    (SELECT COUNT(*) FROM all_checks WHERE section = '7_DATA_COMPAT' AND status = 'FAIL') AS data_fail,
    (SELECT COUNT(*) FROM all_checks WHERE section = '7_DATA_COMPAT' AND status = 'WARNING') AS data_warning
),
summary_row AS (
  SELECT
    '0_SUMMARY'::text AS section,
    'MIGRATION_004_DIAGNOSTIC'::text AS object_name,
    'All 5 Migration 004 objects, 002/003 prerequisites, RLS/policies/ACLs & date integrity pass'::text AS expected_state,
    format(
      'classification=%s m004_match=%s/5 m004_missing=%s m004_conflict=%s prereq_missing=%s prereq_conflict=%s security_fail=%s data_fail=%s data_warning=%s',
      CASE
        WHEN m004_conflict > 0 OR prereq_conflict > 0 OR security_fail > 0 OR data_fail > 0 THEN 'CONFLICTING'
        WHEN m004_match = 0 AND m004_missing = 5 THEN 'NOT APPLIED'
        WHEN m004_missing = 0 AND m004_match = 5 AND prereq_missing = 0 THEN 'FULLY APPLIED'
        ELSE 'PARTIALLY APPLIED'
      END,
      m004_match, m004_missing, m004_conflict, prereq_missing, prereq_conflict, security_fail, data_fail, data_warning
    ) AS actual_state,
    CASE
      WHEN m004_conflict > 0 OR prereq_conflict > 0 OR security_fail > 0 OR data_fail > 0 THEN 'CONFLICTING'
      WHEN m004_match = 0 AND m004_missing = 5 THEN 'NOT APPLIED'
      WHEN m004_missing = 0 AND m004_match = 5 AND prereq_missing = 0 THEN 'FULLY APPLIED'
      ELSE 'PARTIALLY APPLIED'
    END AS definition_state,
    CASE
      WHEN m004_conflict > 0 OR prereq_conflict > 0 OR security_fail > 0 OR data_fail > 0 THEN 'FAIL'
      WHEN prereq_missing > 0 THEN 'FAIL'
      WHEN m004_missing > 0 AND m004_match > 0 THEN 'FAIL'
      WHEN m004_match = 0 AND m004_missing = 5 THEN 'WARNING'
      WHEN data_warning > 0 THEN 'WARNING'
      ELSE 'PASS'
    END AS status
  FROM summary_calc
)
SELECT * FROM summary_row
UNION ALL
SELECT * FROM all_checks
ORDER BY section, object_name;
