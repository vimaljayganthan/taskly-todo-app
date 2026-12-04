// ==============================================================================
// Taskly v2.1.0 — Supabase Migration 005 & title_override Schema Suite
// File: tests/smart_lists_migration_005.test.js
// ==============================================================================

const { test, describe } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');
const MIGRATION_005_PATH = path.join(ROOT_DIR, 'scripts', '005_smart_routine_title_override.sql');
const APP_JS_PATH = path.join(ROOT_DIR, 'public', 'app.js');
const STORE_JS_PATH = path.join(ROOT_DIR, 'storage', 'smartListStore.js');

describe('Taskly v2.1.0 — Migration 005 & title_override Schema Verification', () => {
  const migrationSql = fs.readFileSync(MIGRATION_005_PATH, 'utf8');
  const appJs = fs.readFileSync(APP_JS_PATH, 'utf8');
  const storeJs = fs.readFileSync(STORE_JS_PATH, 'utf8');

  describe('1. Migration 005 SQL File Integrity & Safety', () => {
    test('1.1 Migration file exists and is transaction-wrapped', () => {
      assert.ok(fs.existsSync(MIGRATION_005_PATH), '005_smart_routine_title_override.sql must exist');
      assert.ok(migrationSql.includes('BEGIN;'), 'Migration must contain transaction BEGIN;');
      assert.ok(migrationSql.includes('COMMIT;'), 'Migration must conclude with transaction COMMIT;');
    });

    test('1.2 Pre-migration checks verify prerequisite table and unique constraint', () => {
      assert.ok(migrationSql.includes("tablename = 'smart_routine_completions'"), 'Must verify smart_routine_completions table exists');
      assert.ok(migrationSql.includes("contype = 'u'"), 'Must verify unique constraint exists');
      assert.ok(migrationSql.includes("RAISE EXCEPTION 'Pre-migration check failed"), 'Must abort transaction if prerequisites are missing');
    });

    test('1.3 Uses idempotent ALTER TABLE with TEXT DEFAULT NULL', () => {
      const expectedDdl = 'ALTER TABLE public.smart_routine_completions\n  ADD COLUMN IF NOT EXISTS title_override TEXT DEFAULT NULL;';
      assert.ok(
        migrationSql.includes('ADD COLUMN IF NOT EXISTS title_override TEXT DEFAULT NULL;'),
        'Must add column title_override TEXT DEFAULT NULL idempotently'
      );
    });

    test('1.4 Explicitly notifies PostgREST to reload schema cache', () => {
      assert.ok(
        migrationSql.includes("NOTIFY pgrst, 'reload schema';"),
        "Must include NOTIFY pgrst, 'reload schema'; to clear PGRST204 schema cache error"
      );
    });

    test('1.5 Preserves Row Level Security (RLS)', () => {
      assert.ok(
        migrationSql.includes('ALTER TABLE public.smart_routine_completions ENABLE ROW LEVEL SECURITY;'),
        'Must explicitly confirm RLS remains enabled'
      );
    });

    test('1.6 Post-migration checks validate column creation and nullability', () => {
      assert.ok(migrationSql.includes("column_name = 'title_override'"), 'Must verify title_override column exists in information_schema');
      assert.ok(migrationSql.includes("v_is_nullable <> 'YES'"), 'Must verify column is nullable');
      assert.ok(migrationSql.includes("RAISE NOTICE 'Post-migration verification PASSED"), 'Must log successful verification');
    });

    test('1.7 Documents non-destructive and destructive rollback options in comments', () => {
      assert.ok(migrationSql.includes('OPTION A: Non-Destructive Rollback'), 'Must document non-destructive rollback');
      assert.ok(migrationSql.includes('OPTION B: Destructive Rollback'), 'Must document destructive rollback');
      assert.ok(migrationSql.includes('DROP COLUMN IF EXISTS title_override'), 'Destructive rollback must document column drop');
    });
  });

  describe('2. Client & Backend Query Parity for title_override', () => {
    test('2.1 public/app.js sends title_override in updateTomorrowRoutine upsert', () => {
      assert.ok(
        appJs.includes('title_override: cleanTitle'),
        'updateTomorrowRoutine must pass title_override: cleanTitle to Supabase'
      );
    });

    test('2.2 public/app.js ingests item.title_override in fetchCompletions and fetchTomorrowRoutines', () => {
      assert.ok(
        appJs.includes('item.title_override'),
        'Client must read item.title_override from Supabase responses'
      );
    });

    test('2.3 public/app.js preserves title_override in handleToggleRoutine', () => {
      assert.ok(
        appJs.includes('title_override: current.titleOverride || null'),
        'handleToggleRoutine must preserve title_override during completion toggle'
      );
    });

    test('2.4 storage/smartListStore.js maps title_override and titleOverride bidirectionally', () => {
      assert.ok(
        storeJs.includes('c.titleOverride || c.title_override'),
        'smartListStore must map titleOverride from database c.title_override'
      );
    });
  });

  describe('3. Tomorrow Routine Title Isolation Logic', () => {
    test('3.1 Title override on tomorrow occurrence does not alter master routine title', () => {
      const app = require('../public/app');
      const manager = app.SmartListsManager;
      manager.clearLocalState();

      const routineId = 'rt-iso-1';
      const todayStr = '2026-11-09';
      const tomStr = '2026-11-10';

      manager.state.routines = [
        { id: routineId, title: 'Morning Meditation', recurrence: 'daily', orderIndex: 0 }
      ];

      // Simulate tomorrow title override
      manager.state.completions[`${routineId}_${tomStr}`] = {
        status: 'pending',
        completed: false,
        titleOverride: 'Deep Meditation (30 mins)'
      };

      // 1. Check tomorrow title
      const tomComp = manager.getCompletion(routineId, tomStr);
      assert.strictEqual(tomComp.titleOverride, 'Deep Meditation (30 mins)');

      // 2. Check today title (no override on today)
      const todayComp = manager.getCompletion(routineId, todayStr);
      assert.strictEqual(todayComp.titleOverride, null);

      // 3. Check master routine
      const masterRoutine = manager.state.routines.find(r => r.id === routineId);
      assert.strictEqual(masterRoutine.title, 'Morning Meditation', 'Master routine title must remain unchanged');
    });

    test('3.2 Day after tomorrow does not inherit tomorrow title override', () => {
      const app = require('../public/app');
      const manager = app.SmartListsManager;

      const routineId = 'rt-iso-1';
      const dayAfterStr = '2026-11-11';

      const futureComp = manager.getCompletion(routineId, dayAfterStr);
      assert.strictEqual(futureComp.titleOverride, null, 'Day after tomorrow must have no titleOverride');

      const masterRoutine = manager.state.routines.find(r => r.id === routineId);
      const displayTitle = futureComp.titleOverride || masterRoutine.title;
      assert.strictEqual(displayTitle, 'Morning Meditation', 'Day after tomorrow must display master title');
    });
  });

  describe('4. Migration 005 Staging Hardening Regression Suite', () => {
    const stripSqlComments = (sql) => sql.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--.*$/gm, '');
    const strippedSql = stripSqlComments(migrationSql);

    test('4.1 Documentation and transaction boundary target staging dhuxdiqtxdogsmdbgpzd without data mutation or FORCE RLS', () => {
      assert.match(migrationSql, /dhuxdiqtxdogsmdbgpzd/);
      assert.doesNotMatch(migrationSql, /Production Database Migration:/i);
      assert.doesNotMatch(strippedSql, /COALESCE\([^;]*liucmamlownxfshnaxtc/i, 'Project ref resolution must never fall back to production');
      assert.doesNotMatch(strippedSql, /c_expected_ref[^;]*liucmamlownxfshnaxtc/i);
      assert.doesNotMatch(migrationSql, /(postgres:\/\/|postgresql:\/\/|eyJ[A-Za-z0-9_-]{10,}|sb_secret_|sbp_)/i);
      assert.match(strippedSql, /\bBEGIN;[\s\S]*NOTIFY pgrst,\s*'reload schema';\s*COMMIT;/i);
      const stripSqlStrings = (sql) => sql.replace(/'(?:''|[^'])*'/g, "''");
      assert.doesNotMatch(stripSqlStrings(strippedSql), /\b(UPDATE|DELETE|TRUNCATE)\b/i, 'Forward migration must not mutate existing rows');
      assert.doesNotMatch(strippedSql, /FORCE ROW LEVEL SECURITY/i, 'Must not alter Smart Lists FORCE RLS posture');
    });

    test('4.2 Static SQL checks confirm project lock, exact unique key (user_id, routine_id, date), column schema & policy guards', () => {
      assert.match(strippedSql, /c_expected_ref CONSTANT TEXT := 'dhuxdiqtxdogsmdbgpzd';/);
      assert.match(strippedSql, /c_forbidden_prod_ref CONSTANT TEXT := 'liucmamlownxfshnaxtc';/);
      assert.match(strippedSql, /current_setting\('taskly\.target_project_ref', true\)/);
      assert.match(strippedSql, /c\.conname = 'uq_smart_completions_user_routine_date'/);
      assert.match(strippedSql, /ARRAY\['user_id', 'routine_id', 'date'\]::name\[\]/);
      assert.match(strippedSql, /v_col_type IS DISTINCT FROM 'text' OR v_udt_name IS DISTINCT FROM 'text'/);
      assert.match(strippedSql, /v_default_norm IS NOT NULL AND v_default_norm <> 'null'/);
      assert.match(strippedSql, /v_rls_enabled IS DISTINCT FROM true/);
      assert.match(strippedSql, /v_rls_forced IS DISTINCT FROM false/);
      assert.match(strippedSql, /v_policy_count IS DISTINCT FROM 4/);
      assert.match(strippedSql, /smart_completions_select_policy[\s\S]*smart_completions_insert_policy[\s\S]*smart_completions_update_policy[\s\S]*smart_completions_delete_policy/);
    });

    // Behavioral model faithfully mirroring Migration 005 Step 0..Step 4 checks
    const simulateMigration005 = (env) => {
      const EXPECTED_REF = 'dhuxdiqtxdogsmdbgpzd';
      const FORBIDDEN_PROD = 'liucmamlownxfshnaxtc';
      const clean = (v) => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);

      // Step 0: Project identity lock
      const tEnv = clean(env.settings?.['taskly.env'])?.toLowerCase() || null;
      const aEnv = clean(env.settings?.['app.environment'])?.toLowerCase() || null;
      if (tEnv === 'production' || aEnv === 'production'
          || (tEnv !== null && tEnv !== 'staging')
          || (aEnv !== null && aEnv !== 'staging')) {
        throw new Error('PROJECT_ENV_LOCK_REJECTED');
      }
      const refs = {
        targetRef: clean(env.settings?.['taskly.target_project_ref']),
        expectedRef: clean(env.settings?.['taskly.expected_supabase_ref']),
        appRef: clean(env.settings?.['app.supabase_project_ref']),
        sbRef: clean(env.settings?.['supabase.project_ref'])
      };
      if (Object.values(refs).includes(FORBIDDEN_PROD)) {
        throw new Error('FORBIDDEN_PRODUCTION_REF');
      }
      const resolvedRef = refs.targetRef || refs.expectedRef || refs.appRef || refs.sbRef;
      if (!resolvedRef) {
        throw new Error('MISSING_PROJECT_IDENTITY');
      }
      if (Object.values(refs).some((r) => r !== null && r !== EXPECTED_REF)) {
        throw new Error('PROJECT_IDENTITY_MISMATCH');
      }

      // Step 1: Prerequisites & exact unique key (user_id, routine_id, date)
      const tables = new Set(env.tables || []);
      if (!tables.has('smart_routines') || !tables.has('smart_routine_completions')) {
        throw new Error('MISSING_PREREQUISITE_TABLE');
      }
      const cols = env.completionsColumns || {};
      for (const reqCol of ['user_id', 'routine_id', 'date', 'status', 'original_date']) {
        if (!cols[reqCol]) {
          throw new Error(`MISSING_PREREQUISITE_COLUMN:${reqCol}`);
        }
      }
      const uq = (env.constraints || []).find((c) => c.name === 'uq_smart_completions_user_routine_date');
      if (!uq) {
        throw new Error('MISSING_UNIQUE_CONSTRAINT');
      }
      if (uq.contype !== 'u' || uq.validated !== true
          || !Array.isArray(uq.cols) || uq.cols.join(',') !== 'user_id,routine_id,date') {
        throw new Error('CONFLICTING_UNIQUE_CONSTRAINT');
      }

      // Step 2: ADD COLUMN IF NOT EXISTS + column conflict verification
      const nextCols = { ...cols };
      if (!nextCols.title_override) {
        nextCols.title_override = { dataType: 'text', udtName: 'text', nullable: 'YES', defaultValue: null };
      }
      const col = nextCols.title_override;
      const defaultNorm = col.defaultValue == null
        ? null
        : String(col.defaultValue).toLowerCase().replace(/::(character varying|varchar|text)/g, '').replace(/\s+/g, '');
      if (col.dataType !== 'text' || col.udtName !== 'text' || col.nullable !== 'YES'
          || (defaultNorm !== null && defaultNorm !== 'null')) {
        throw new Error('COLUMN_DEFINITION_CONFLICT');
      }

      // Step 4: RLS, exact 4 policies & privileges verification
      if (env.rlsEnabled !== true) throw new Error('RLS_DISABLED');
      if (env.rlsForced !== false) throw new Error('RLS_FORCED_CHANGED');

      const expectedPols = [
        { name: 'smart_completions_select_policy', cmd: 'SELECT', qual: true, withCheck: false },
        { name: 'smart_completions_insert_policy', cmd: 'INSERT', qual: false, withCheck: true },
        { name: 'smart_completions_update_policy', cmd: 'UPDATE', qual: true, withCheck: true },
        { name: 'smart_completions_delete_policy', cmd: 'DELETE', qual: true, withCheck: false }
      ];
      const pols = env.policies || [];
      if (pols.length !== 4) throw new Error('UNEXPECTED_POLICY_COUNT');
      const ownerExpr = /^(\(+auth\.uid\(\)=user_id\)+|\(+user_id=auth\.uid\(\)\)+)$/;
      for (const exp of expectedPols) {
        const p = pols.find((x) => x.name === exp.name);
        if (!p || p.permissive !== 'PERMISSIVE' || p.cmd !== exp.cmd
            || !Array.isArray(p.roles) || p.roles.join(',') !== 'authenticated') {
          throw new Error(`POLICY_MODIFIED:${exp.name}`);
        }
        const qNorm = String(p.qual || '').toLowerCase().replace(/["\s]/g, '');
        const wNorm = String(p.withCheck || '').toLowerCase().replace(/["\s]/g, '');
        if ((exp.qual && !ownerExpr.test(qNorm)) || (!exp.qual && p.qual != null)) {
          throw new Error(`POLICY_QUAL_WEAKENED:${exp.name}`);
        }
        if ((exp.withCheck && !ownerExpr.test(wNorm)) || (!exp.withCheck && p.withCheck != null)) {
          throw new Error(`POLICY_WITH_CHECK_WEAKENED:${exp.name}`);
        }
      }
      if ((env.unauthPrivs || 0) > 0 || (env.forbiddenAuthPrivs || 0) > 0) {
        throw new Error('PRIVILEGE_ESCALATION');
      }

      return { ...env, completionsColumns: nextCols, reloadedSchema: true };
    };

    const validBaseEnv = () => ({
      settings: { 'taskly.target_project_ref': 'dhuxdiqtxdogsmdbgpzd' },
      tables: ['smart_routines', 'smart_routine_completions'],
      completionsColumns: {
        user_id: { dataType: 'uuid', udtName: 'uuid', nullable: 'NO' },
        routine_id: { dataType: 'uuid', udtName: 'uuid', nullable: 'NO' },
        date: { dataType: 'character varying', udtName: 'varchar', nullable: 'NO' },
        status: { dataType: 'character varying', udtName: 'varchar', nullable: 'NO' },
        original_date: { dataType: 'date', udtName: 'date', nullable: 'YES' }
      },
      constraints: [
        { name: 'uq_smart_completions_user_routine_date', contype: 'u', validated: true, cols: ['user_id', 'routine_id', 'date'] }
      ],
      rlsEnabled: true,
      rlsForced: false,
      policies: [
        { name: 'smart_completions_select_policy', permissive: 'PERMISSIVE', cmd: 'SELECT', roles: ['authenticated'], qual: '(auth.uid() = user_id)', withCheck: null },
        { name: 'smart_completions_insert_policy', permissive: 'PERMISSIVE', cmd: 'INSERT', roles: ['authenticated'], qual: null, withCheck: '(auth.uid() = user_id)' },
        { name: 'smart_completions_update_policy', permissive: 'PERMISSIVE', cmd: 'UPDATE', roles: ['authenticated'], qual: '(auth.uid() = user_id)', withCheck: '(auth.uid() = user_id)' },
        { name: 'smart_completions_delete_policy', permissive: 'PERMISSIVE', cmd: 'DELETE', roles: ['authenticated'], qual: '(auth.uid() = user_id)', withCheck: null }
      ],
      unauthPrivs: 0,
      forbiddenAuthPrivs: 0
    });

    test('4.3 Rejects wrong, unset, or production project identity with zero production fallback', () => {
      assert.throws(() => simulateMigration005({ ...validBaseEnv(), settings: {} }), /MISSING_PROJECT_IDENTITY/);
      assert.throws(() => simulateMigration005({
        ...validBaseEnv(),
        settings: { 'taskly.target_project_ref': 'liucmamlownxfshnaxtc' }
      }), /FORBIDDEN_PRODUCTION_REF/);
      assert.throws(() => simulateMigration005({
        ...validBaseEnv(),
        settings: { 'taskly.target_project_ref': 'wrongprojectref12345' }
      }), /PROJECT_IDENTITY_MISMATCH/);
      assert.throws(() => simulateMigration005({
        ...validBaseEnv(),
        settings: {
          'taskly.target_project_ref': 'dhuxdiqtxdogsmdbgpzd',
          'supabase.project_ref': 'wrongotherprojectref'
        }
      }), /PROJECT_IDENTITY_MISMATCH/);
      assert.throws(() => simulateMigration005({
        ...validBaseEnv(),
        settings: { 'taskly.target_project_ref': 'dhuxdiqtxdogsmdbgpzd', 'taskly.env': 'production' }
      }), /PROJECT_ENV_LOCK_REJECTED/);
    });

    test('4.4 Rejects missing prerequisites and generic/incorrect unique constraints', () => {
      assert.throws(() => simulateMigration005({
        ...validBaseEnv(),
        tables: ['smart_routines']
      }), /MISSING_PREREQUISITE_TABLE/);

      const noOrigDate = validBaseEnv();
      delete noOrigDate.completionsColumns.original_date;
      assert.throws(() => simulateMigration005(noOrigDate), /MISSING_PREREQUISITE_COLUMN:original_date/);

      // Unrelated unique constraint under another name must fail
      assert.throws(() => simulateMigration005({
        ...validBaseEnv(),
        constraints: [{ name: 'uq_other', contype: 'u', validated: true, cols: ['user_id'] }]
      }), /MISSING_UNIQUE_CONSTRAINT/);

      // Partial or reordered columns under expected name must fail
      assert.throws(() => simulateMigration005({
        ...validBaseEnv(),
        constraints: [{ name: 'uq_smart_completions_user_routine_date', contype: 'u', validated: true, cols: ['user_id', 'routine_id'] }]
      }), /CONFLICTING_UNIQUE_CONSTRAINT/);

      assert.throws(() => simulateMigration005({
        ...validBaseEnv(),
        constraints: [{ name: 'uq_smart_completions_user_routine_date', contype: 'u', validated: true, cols: ['date', 'user_id', 'routine_id'] }]
      }), /CONFLICTING_UNIQUE_CONSTRAINT/);

      assert.throws(() => simulateMigration005({
        ...validBaseEnv(),
        constraints: [{ name: 'uq_smart_completions_user_routine_date', contype: 'u', validated: false, cols: ['user_id', 'routine_id', 'date'] }]
      }), /CONFLICTING_UNIQUE_CONSTRAINT/);
    });

    test('4.5 Rejects conflicting existing title_override column definitions and weakened RLS/policies', () => {
      const wrongType = validBaseEnv();
      wrongType.completionsColumns.title_override = { dataType: 'character varying', udtName: 'varchar', nullable: 'YES', defaultValue: null };
      assert.throws(() => simulateMigration005(wrongType), /COLUMN_DEFINITION_CONFLICT/);

      const notNullable = validBaseEnv();
      notNullable.completionsColumns.title_override = { dataType: 'text', udtName: 'text', nullable: 'NO', defaultValue: null };
      assert.throws(() => simulateMigration005(notNullable), /COLUMN_DEFINITION_CONFLICT/);

      const nonNullDefault = validBaseEnv();
      nonNullDefault.completionsColumns.title_override = { dataType: 'text', udtName: 'text', nullable: 'YES', defaultValue: "'Untitled'::text" };
      assert.throws(() => simulateMigration005(nonNullDefault), /COLUMN_DEFINITION_CONFLICT/);

      assert.throws(() => simulateMigration005({ ...validBaseEnv(), rlsEnabled: false }), /RLS_DISABLED/);

      const weakenedPolicy = validBaseEnv();
      weakenedPolicy.policies[0].qual = 'true';
      assert.throws(() => simulateMigration005(weakenedPolicy), /POLICY_QUAL_WEAKENED:smart_completions_select_policy/);
    });

    test('4.6 Idempotent re-execution succeeds across repeated runs when schema and NULL::text default match', () => {
      const firstRun = simulateMigration005(validBaseEnv());
      assert.deepStrictEqual(firstRun.completionsColumns.title_override, {
        dataType: 'text',
        udtName: 'text',
        nullable: 'YES',
        defaultValue: null
      });
      assert.strictEqual(firstRun.reloadedSchema, true);

      // Re-run with PostgreSQL-normalized NULL::text default succeeds idempotently
      const secondRun = simulateMigration005({
        ...firstRun,
        completionsColumns: {
          ...firstRun.completionsColumns,
          title_override: { dataType: 'text', udtName: 'text', nullable: 'YES', defaultValue: 'NULL::text' }
        }
      });
      assert.strictEqual(secondRun.reloadedSchema, true);
    });
  });
});
