/**
 * Comprehensive Regression Suite: SupabaseSmartListAdapter & Server Integration
 *
 * Verifies all Phase 1 & Phase 2 requirements:
 *  1. Creating, sorting, filtering, updating, and deleting Smart Lists (entire & occurrence scopes)
 *  2. 4-state routine lifecycle (pending, completed, postponed, cancelled, undo-cancel) & carry-forward
 *  3. Strict multi-user tenant isolation & production fail-closed (never falls back to local JSON)
 *  4. Concurrent updates & duplicate submission safety (unique-constraint upserts & 409 conflict checks)
 *  5. Empty & invalid input validation
 *  6. Network failure (503) & Supabase timeout (504) resilience
 *  7. Persistence across refresh (re-instantiated adapter reading authoritative state)
 *  8. Express API integration (/api/smart-lists/* & /api/analytics/productivity)
 *  9. DailyReportScheduler cron & 10-day retention compatibility
 * 10. Forward-only Migration 010 validation & data/smart_lists.json immutability
 */

const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { execFileSync } = require('node:child_process');

const ROOT_DIR = path.join(__dirname, '..');
const SmartListStore = require('../storage/smartListStore');
const {
  SupabaseSmartListAdapter,
  getScopedSmartListStore,
  setSmartListStore,
  resetSmartListStore
} = SmartListStore;
const DailyReportScheduler = require('../services/dailyReportScheduler');
const { setStorage, resetStorage } = require('../storage/taskStore');

const VALID_DB_STATUSES = new Set(['completed', 'pending', 'postponed', 'cancelled']);

/**
 * Faithful in-memory Supabase PostgREST mock enforcing PostgreSQL unique constraints,
 * CHECK constraints, RLS-like filtering, and configurable fault injection (network/timeout).
 */
class MockSupabaseDb {
  constructor() {
    this.tables = {
      smart_routines: [],
      smart_routine_completions: [],
      smart_routine_reports: [],
      smart_routine_settings: [],
      todos: []
    };
    this.fault = null; // { type: 'network' | 'timeout' | 'rls', delayMs?: number, table?: string }
  }

  createClient(rlsUserId = null) {
    const db = this;
    return {
      auth: {
        admin: {
          async listUsers() {
            const ids = new Set();
            for (const r of db.tables.smart_routines) ids.add(r.user_id);
            for (const s of db.tables.smart_routine_settings) ids.add(s.user_id);
            return { data: { users: Array.from(ids).map(id => ({ id })) }, error: null };
          }
        }
      },
      from(tableName) {
        return new MockQueryBuilder(db, tableName, rlsUserId);
      }
    };
  }

  _clone(row) {
    return row ? JSON.parse(JSON.stringify(row)) : row;
  }

  _checkConstraints(tableName, row) {
    if (tableName === 'smart_routine_completions') {
      if (row.status && !VALID_DB_STATUSES.has(row.status)) {
        const err = new Error(`new row violates check constraint "chk_smart_completions_status": ${row.status}`);
        err.code = '23514';
        throw err;
      }
    }
    if (tableName === 'smart_routines') {
      if (typeof row.title === 'string' && row.title.length > 150) {
        const err = new Error('value too long for type character varying(150)');
        err.code = '22001';
        throw err;
      }
      if (row.recurrence !== undefined && row.recurrence !== 'daily' && row.recurrence !== 'once') {
        const err = new Error(`new row for relation "smart_routines" violates check constraint "chk_smart_routines_recurrence"`);
        err.code = '23514';
        throw err;
      }
      if (row.start_date && row.end_date && row.end_date < row.start_date) {
        const err = new Error(`new row for relation "smart_routines" violates check constraint "chk_smart_routines_date_range"`);
        err.code = '23514';
        throw err;
      }
    }
  }

  _uniqueKey(tableName, row) {
    if (tableName === 'smart_routine_completions') {
      return `${row.user_id}|${row.routine_id}|${row.date}`;
    }
    if (tableName === 'smart_routine_reports') {
      return `${row.user_id}|${row.date}`;
    }
    if (tableName === 'smart_routine_settings') {
      return `${row.user_id}`;
    }
    return row.id;
  }
}

class MockQueryBuilder {
  constructor(db, tableName, rlsUserId) {
    this.db = db;
    this.tableName = tableName;
    this.rlsUserId = rlsUserId;
    this.op = 'select';
    this.payload = null;
    this.upsertOpts = null;
    this.filters = [];
    this.orders = [];
    this.limitCount = null;
    this.expectSingle = false;
    this.expectMaybeSingle = false;
  }

  select() { return this; }
  insert(payload) { this.op = 'insert'; this.payload = Array.isArray(payload) ? payload : [payload]; return this; }
  update(payload) { this.op = 'update'; this.payload = payload; return this; }
  upsert(payload, opts = {}) { this.op = 'upsert'; this.payload = Array.isArray(payload) ? payload : [payload]; this.upsertOpts = opts; return this; }
  delete() { this.op = 'delete'; return this; }
  eq(col, val) { this.filters.push(r => r[col] === val); return this; }
  gte(col, val) { this.filters.push(r => r[col] >= val); return this; }
  in(col, vals) { const set = new Set(vals); this.filters.push(r => set.has(r[col])); return this; }
  order(col, { ascending = true } = {}) { this.orders.push({ col, ascending }); return this; }
  limit(n) { this.limitCount = n; return this; }
  single() { this.expectSingle = true; return this; }
  maybeSingle() { this.expectMaybeSingle = true; return this; }

  then(resolve, reject) {
    return this._execute().then(resolve, reject);
  }

  async _execute() {
    const fault = this.db.fault;
    if (fault && (!fault.table || fault.table === this.tableName)) {
      if (fault.type === 'timeout') {
        await new Promise(r => setTimeout(r, fault.delayMs || 300));
      } else if (fault.type === 'network') {
        throw new TypeError('fetch failed: ECONNREFUSED');
      } else if (fault.type === 'rls') {
        return { data: null, error: { code: '42501', message: 'new row violates row-level security policy' } };
      }
    }

    const rows = this.db.tables[this.tableName];
    if (!rows) {
      return { data: null, error: { code: '42P01', message: `relation "${this.tableName}" does not exist` } };
    }

    const applyFilters = (list) => list.filter(r => {
      if (this.rlsUserId && r.user_id !== this.rlsUserId) return false;
      return this.filters.every(fn => fn(r));
    });

    try {
      let resultRows = [];

      if (this.op === 'select') {
        resultRows = applyFilters(rows).map(r => this.db._clone(r));
      } else if (this.op === 'insert') {
        for (const item of this.payload) {
          if (this.rlsUserId && item.user_id !== this.rlsUserId) {
            return { data: null, error: { code: '42501', message: 'row-level security policy violation' } };
          }
          const copy = this.db._clone(item);
          this.db._checkConstraints(this.tableName, copy);
          const key = this.db._uniqueKey(this.tableName, copy);
          if (rows.some(existing => this.db._uniqueKey(this.tableName, existing) === key)) {
            return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint' } };
          }
          rows.push(copy);
          resultRows.push(this.db._clone(copy));
        }
      } else if (this.op === 'upsert') {
        for (const item of this.payload) {
          if (this.rlsUserId && item.user_id !== this.rlsUserId) {
            return { data: null, error: { code: '42501', message: 'row-level security policy violation' } };
          }
          const copy = this.db._clone(item);
          this.db._checkConstraints(this.tableName, copy);
          const key = this.db._uniqueKey(this.tableName, copy);
          const idx = rows.findIndex(existing => this.db._uniqueKey(this.tableName, existing) === key);
          if (idx !== -1) {
            if (!this.upsertOpts?.ignoreDuplicates) {
              rows[idx] = Object.assign({}, rows[idx], copy, { id: rows[idx].id });
              resultRows.push(this.db._clone(rows[idx]));
            }
          } else {
            rows.push(copy);
            resultRows.push(this.db._clone(copy));
          }
        }
      } else if (this.op === 'update') {
        const matched = applyFilters(rows);
        for (const row of matched) {
          const next = Object.assign({}, row, this.db._clone(this.payload));
          this.db._checkConstraints(this.tableName, next);
          Object.assign(row, next);
          resultRows.push(this.db._clone(row));
        }
      } else if (this.op === 'delete') {
        const matched = applyFilters(rows);
        const matchedSet = new Set(matched);
        for (let i = rows.length - 1; i >= 0; i--) {
          if (matchedSet.has(rows[i])) {
            resultRows.push(this.db._clone(rows[i]));
            rows.splice(i, 1);
          }
        }
        // Emulate ON DELETE CASCADE from smart_routines -> smart_routine_completions
        if (this.tableName === 'smart_routines' && resultRows.length > 0) {
          const deletedIds = new Set(resultRows.map(r => r.id));
          const comps = this.db.tables.smart_routine_completions;
          for (let i = comps.length - 1; i >= 0; i--) {
            if (deletedIds.has(comps[i].routine_id)) {
              comps.splice(i, 1);
            }
          }
        }
      }

      for (let i = this.orders.length - 1; i >= 0; i--) {
        const { col, ascending } = this.orders[i];
        resultRows.sort((a, b) => {
          const va = a[col] ?? '';
          const vb = b[col] ?? '';
          if (va < vb) return ascending ? -1 : 1;
          if (va > vb) return ascending ? 1 : -1;
          return 0;
        });
      }

      if (typeof this.limitCount === 'number') {
        resultRows = resultRows.slice(0, this.limitCount);
      }

      if (this.expectSingle) {
        if (resultRows.length === 0) {
          return { data: null, error: { code: 'PGRST116', message: 'No rows found' } };
        }
        return { data: resultRows[0], error: null };
      }
      if (this.expectMaybeSingle) {
        return { data: resultRows[0] || null, error: null };
      }
      return { data: resultRows, error: null };
    } catch (err) {
      return { data: null, error: { code: err.code || '23000', message: err.message } };
    }
  }
}

/**
 * In-process Express request dispatcher (works cleanly inside sandboxed runners without binding TCP sockets).
 */
function dispatchExpress(app, { method = 'GET', url = '/', headers = {}, body = undefined } = {}) {
  return new Promise((resolve, reject) => {
    const req = new http.IncomingMessage(null);
    req.method = method;
    req.url = url;
    req.headers = { host: 'localhost:3000', ...headers };
    req.connection = { remoteAddress: '127.0.0.1' };
    req.socket = { remoteAddress: '127.0.0.1' };

    const rawBody = body !== undefined ? JSON.stringify(body) : null;
    if (rawBody !== null) {
      req.headers['content-type'] = 'application/json';
      req.headers['content-length'] = String(Buffer.byteLength(rawBody));
      req.body = body;
      req._body = true;
    }

    const resHeaders = {};
    const chunks = [];
    const res = new http.ServerResponse(req);
    res.setHeader = (k, v) => { resHeaders[String(k).toLowerCase()] = v; };
    res.getHeader = (k) => resHeaders[String(k).toLowerCase()];
    res.removeHeader = (k) => { delete resHeaders[String(k).toLowerCase()]; };
    res.writeHead = (code, hdrs) => {
      res.statusCode = code;
      if (hdrs) Object.entries(hdrs).forEach(([k, v]) => { resHeaders[k.toLowerCase()] = v; });
      return res;
    };
    res.write = (chunk) => { chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))); return true; };
    res.end = (chunk) => {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      const text = Buffer.concat(chunks).toString('utf8');
      let json = null;
      try { json = JSON.parse(text); } catch (_) {}
      resolve({ status: res.statusCode, headers: resHeaders, text, json });
    };

    app.handle(req, res, reject);
    process.nextTick(() => {
      if (rawBody !== null) req.push(rawBody);
      req.push(null);
    });
  });
}

describe('Phase 1 & 2 — SupabaseSmartListAdapter Complete Regression Suite', () => {
  const USER_ALICE = '11111111-1111-4111-8111-111111111111';
  const USER_BOB = '22222222-2222-4222-8222-222222222222';
  let db;
  let aliceAdapter;
  let bobAdapter;

  beforeEach(() => {
    db = new MockSupabaseDb();
    aliceAdapter = new SupabaseSmartListAdapter(db.createClient(USER_ALICE));
    bobAdapter = new SupabaseSmartListAdapter(db.createClient(USER_BOB));
  });

  afterEach(() => {
    resetSmartListStore();
    resetStorage();
  });

  // ==========================================================================
  // 1. CRUD, Sorting, Filtering, Recurring & Occurrence Operations
  // ==========================================================================
  describe('1. Creating, Updating, Deleting, Sorting & Recurring Routines', () => {
    test('Creates routines, preserves orderIndex sorting, updates title/order, and deletes cleanly', async () => {
      const r2 = await aliceAdapter.addRoutine(USER_ALICE, { title: 'Evening Reading', orderIndex: 2 });
      const r1 = await aliceAdapter.addRoutine(USER_ALICE, { title: 'Morning Hydration', orderIndex: 0 });
      const r3 = await aliceAdapter.addRoutine(USER_ALICE, { title: 'Midday Walk', orderIndex: 1 });

      const list = await aliceAdapter.getRoutines(USER_ALICE);
      assert.deepStrictEqual(list.map(r => r.title), ['Morning Hydration', 'Midday Walk', 'Evening Reading']);
      assert.strictEqual(list[0].id, r1.id);

      const updated = await aliceAdapter.updateRoutine(USER_ALICE, r3.id, { title: 'Power Walk', orderIndex: 3 });
      assert.strictEqual(updated.title, 'Power Walk');
      assert.strictEqual(updated.orderIndex, 3);

      const reordered = await aliceAdapter.getRoutines(USER_ALICE);
      assert.deepStrictEqual(reordered.map(r => r.title), ['Morning Hydration', 'Evening Reading', 'Power Walk']);

      const deleted = await aliceAdapter.deleteRoutine(USER_ALICE, r2.id);
      assert.strictEqual(deleted, true);
      const remaining = await aliceAdapter.getRoutines(USER_ALICE);
      assert.deepStrictEqual(remaining.map(r => r.title), ['Morning Hydration', 'Power Walk']);
    });

    test('Supports 4-state routine lifecycle, postponement scheduling, cancel, undo-cancel, and occurrence-scoped deletion', async () => {
      const r = await aliceAdapter.addRoutine(USER_ALICE, { title: 'Deep Work Block' });

      const completed = await aliceAdapter.setRoutineStatus(USER_ALICE, {
        routineId: r.id,
        date: '2026-12-01',
        status: 'completed'
      });
      assert.strictEqual(completed.record.status, 'completed');
      assert.strictEqual(completed.record.completed, true);

      const postponed = await aliceAdapter.postponeRoutine(USER_ALICE, r.id, '2026-12-02', '2026-12-03');
      assert.strictEqual(postponed.record.status, 'postponed');
      assert.strictEqual(postponed.targetRecord.date, '2026-12-03');
      assert.strictEqual(postponed.targetRecord.carriedForward, true);

      const cancelled = await aliceAdapter.cancelRoutine(USER_ALICE, r.id, '2026-12-04', 'sick_day');
      assert.strictEqual(cancelled.status, 'cancelled');
      assert.strictEqual(cancelled.cancellationReason, 'sick_day');

      const undone = await aliceAdapter.undoCancelRoutine(USER_ALICE, r.id, '2026-12-04');
      assert.strictEqual(undone.success, true);
      assert.strictEqual(undone.status, 'pending');

      // Occurrence-scoped removal writes valid PostgreSQL CHECK status='cancelled' with removal reason
      const removedRes = await aliceAdapter.deleteRoutine(USER_ALICE, r.id, { scope: 'occurrence', date: '2026-12-05' });
      assert.strictEqual(removedRes.success, true);
      const nextDay = await aliceAdapter.getNextDayRoutines(USER_ALICE, { date: '2026-12-05' });
      assert.strictEqual(nextDay.routines.some(x => x.routineId === r.id), false);
      // Master routine still exists for other dates
      const stillExists = await aliceAdapter.getRoutines(USER_ALICE);
      assert.strictEqual(stillExists.length, 1);
    });

    test('Tomorrow-only assignment and occurrence title override with applyToFuture preserve today title', async () => {
      const todayStr = new Date().toISOString().slice(0, 10);
      const tomorrowStr = '2099-05-02';

      const assigned = await aliceAdapter.assignRoutineToDate(USER_ALICE, {
        title: 'One-Day Demo Prep',
        date: tomorrowStr,
        isOneDay: true
      });
      assert.strictEqual(assigned.routine.title, 'One-Day Demo Prep');

      // Hidden from today, visible on target tomorrow date
      const nextDayList = await aliceAdapter.getNextDayRoutines(USER_ALICE, { date: tomorrowStr });
      assert.strictEqual(nextDayList.routines.some(r => r.title === 'One-Day Demo Prep'), true);

      // Update occurrence title with applyToFuture=true
      const edited = await aliceAdapter.updateOccurrenceTitle(USER_ALICE, {
        routineId: assigned.routine.id,
        date: tomorrowStr,
        title: 'Daily Demo Prep',
        applyToFuture: true
      });
      assert.strictEqual(edited.success, true);
      assert.strictEqual(edited.routine.title, 'Daily Demo Prep');

      // Today's completion record preserves the original title via titleOverride
      const todayComps = await aliceAdapter.getCompletions(USER_ALICE, todayStr);
      const todayMarker = todayComps.find(c => c.routineId === assigned.routine.id);
      assert.strictEqual(todayMarker.titleOverride, 'One-Day Demo Prep');
    });
  });

  // ==========================================================================
  // 2. User Isolation & Production Fail-Closed Security
  // ==========================================================================
  describe('2. Multi-User Tenant Isolation & Production Fail-Closed Guard', () => {
    test('Strictly isolates Alice and Bob across routines, completions, reports, and settings', async () => {
      const aliceRoutine = await aliceAdapter.addRoutine(USER_ALICE, { title: 'Alice Journal' });
      const bobRoutine = await bobAdapter.addRoutine(USER_BOB, { title: 'Bob Workout' });

      await aliceAdapter.setRoutineStatus(USER_ALICE, { routineId: aliceRoutine.id, date: '2026-12-01', status: 'completed' });
      await bobAdapter.saveSettings(USER_BOB, { dailySummaryTime: '21:15', timezone: 'Asia/Kolkata' });

      assert.strictEqual((await aliceAdapter.getRoutines(USER_ALICE)).length, 1);
      assert.strictEqual((await bobAdapter.getRoutines(USER_BOB)).length, 1);
      assert.strictEqual((await bobAdapter.getCompletions(USER_BOB, '2026-12-01')).length, 0);

      // Bob cannot update, delete, or change status of Alice's routine
      assert.strictEqual(await bobAdapter.updateRoutine(USER_BOB, aliceRoutine.id, { title: 'Hijacked' }), null);
      assert.strictEqual(await bobAdapter.deleteRoutine(USER_BOB, aliceRoutine.id), false);
      await assert.rejects(
        () => bobAdapter.setRoutineStatus(USER_BOB, { routineId: aliceRoutine.id, date: '2026-12-01', status: 'cancelled' }),
        err => err.statusCode === 404
      );

      // Alice's settings remain unaffected by Bob's settings
      const aliceSettings = await aliceAdapter.getSettings(USER_ALICE);
      assert.strictEqual(aliceSettings.dailySummaryTime, '22:00');
      assert.strictEqual((await bobAdapter.getSettings(USER_BOB)).dailySummaryTime, '21:15');
      assert.strictEqual(bobRoutine.userId, USER_BOB);
    });

    test('getScopedSmartListStore fails closed in production and never falls back to local JSON', () => {
      const origNodeEnv = process.env.NODE_ENV;
      const origVercel = process.env.VERCEL;
      const origUrl = process.env.SUPABASE_URL;
      const origKey = process.env.SUPABASE_ANON_KEY;
      try {
        process.env.NODE_ENV = 'production';
        delete process.env.VERCEL;
        delete process.env.SUPABASE_URL;
        delete process.env.SUPABASE_ANON_KEY;

        // Missing Supabase config in production must fail closed (503), never returning local JSON store
        assert.throws(
          () => getScopedSmartListStore({ userToken: 'jwt-token-xyz' }),
          err => err.statusCode === 503 && /fail closed/i.test(err.message)
        );

        // With Supabase config present, missing req.userToken must fail closed (401)
        process.env.SUPABASE_URL = 'https://example.supabase.co';
        process.env.SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.valid_placeholder_key';
        assert.throws(
          () => getScopedSmartListStore({}),
          err => err.statusCode === 401
        );

        // Authenticated production request returns a SupabaseSmartListAdapter instance
        const prodStore = getScopedSmartListStore({ userToken: 'jwt-valid-user-token' });
        assert.ok(prodStore instanceof SupabaseSmartListAdapter, 'Production must return SupabaseSmartListAdapter');
      } finally {
        if (origNodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = origNodeEnv;
        if (origVercel === undefined) delete process.env.VERCEL; else process.env.VERCEL = origVercel;
        if (origUrl === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = origUrl;
        if (origKey === undefined) delete process.env.SUPABASE_ANON_KEY; else process.env.SUPABASE_ANON_KEY = origKey;
      }
    });
  });

  // ==========================================================================
  // 3. Concurrent Updates & Duplicate Submissions
  // ==========================================================================
  describe('3. Concurrent Updates & Duplicate Submission Safety', () => {
    test('Rejects duplicate routine titles (case-insensitive) with 409 Conflict', async () => {
      await aliceAdapter.addRoutine(USER_ALICE, { title: 'Stretch Routine' });
      await assert.rejects(
        () => aliceAdapter.addRoutine(USER_ALICE, { title: '  stretch routine  ' }),
        err => err.statusCode === 409
      );
      // Different user MAY create the same routine name
      const bobCopy = await bobAdapter.addRoutine(USER_BOB, { title: 'Stretch Routine' });
      assert.strictEqual(bobCopy.title, 'Stretch Routine');
    });

    test('Handles concurrent status toggles, duplicate postponements, and concurrent report saves without duplicate rows', async () => {
      const r = await aliceAdapter.addRoutine(USER_ALICE, { title: 'Concurrent Habit' });

      // Fire 6 concurrent status updates for the exact same (user, routine, date)
      await Promise.all([
        aliceAdapter.setRoutineStatus(USER_ALICE, { routineId: r.id, date: '2026-12-01', status: 'completed' }),
        aliceAdapter.setRoutineStatus(USER_ALICE, { routineId: r.id, date: '2026-12-01', status: 'pending' }),
        aliceAdapter.setRoutineStatus(USER_ALICE, { routineId: r.id, date: '2026-12-01', status: 'completed' }),
        aliceAdapter.postponeRoutine(USER_ALICE, r.id, '2026-12-02', '2026-12-03'),
        aliceAdapter.postponeRoutine(USER_ALICE, r.id, '2026-12-02', '2026-12-03'),
        aliceAdapter.saveSettings(USER_ALICE, { dailySummaryTime: '20:30' })
      ]);

      const day1Comps = await aliceAdapter.getCompletions(USER_ALICE, '2026-12-01');
      assert.strictEqual(day1Comps.length, 1, 'Exactly one row must exist per (user, routine, date)');

      const day3Comps = await aliceAdapter.getCompletions(USER_ALICE, '2026-12-03');
      assert.strictEqual(day3Comps.length, 1, 'Duplicate postpone calls must never create duplicate target rows');

      // Duplicate report submissions for the same date converge to 1 row
      await Promise.all([
        aliceAdapter.saveReport(USER_ALICE, { date: '2026-12-01', completedRoutines: ['Concurrent Habit'], incompleteRoutines: [] }),
        aliceAdapter.saveReport(USER_ALICE, { date: '2026-12-01', completedRoutines: ['Concurrent Habit'], incompleteRoutines: [] })
      ]);
      const reports = await aliceAdapter.getReports(USER_ALICE);
      assert.strictEqual(reports.filter(rep => rep.date === '2026-12-01').length, 1);
    });
  });

  // ==========================================================================
  // 4. Empty/Invalid Data, Network Failures & Supabase Timeouts
  // ==========================================================================
  describe('4. Validation, Network Failure (503) & Timeout (504) Resilience', () => {
    test('Rejects empty, oversized, and invalid inputs cleanly with 400/401', async () => {
      await assert.rejects(() => aliceAdapter.getRoutines(''), err => err.statusCode === 401);
      await assert.rejects(() => aliceAdapter.addRoutine(USER_ALICE, { title: '   ' }), err => err.statusCode === 400);
      await assert.rejects(() => aliceAdapter.addRoutine(USER_ALICE, { title: 'x'.repeat(151) }), err => err.statusCode === 400);
      await assert.rejects(() => aliceAdapter.addRoutine(USER_ALICE, { title: 'Bad order', orderIndex: -5 }), err => err.statusCode === 400);
      await assert.rejects(() => aliceAdapter.carryForward(USER_ALICE, { date: '2026-12-01', decision: 'maybe' }), err => err.statusCode === 400);
      await assert.rejects(() => aliceAdapter.resetStreak(USER_ALICE, { resetAt: 'not-a-timestamp' }), err => err.statusCode === 400);
      await assert.rejects(() => aliceAdapter.saveReport(USER_ALICE, {}), err => err.statusCode === 400);
    });

    test('Maps Supabase network outage cleanly to 503 Service Unavailable', async () => {
      db.fault = { type: 'network' };
      await assert.rejects(
        () => aliceAdapter.getRoutines(USER_ALICE),
        err => err.statusCode === 503 && err.code === 'SUPABASE_NETWORK_ERROR'
      );
      db.fault = null;
      // Recovers immediately once network returns
      const recovered = await aliceAdapter.getRoutines(USER_ALICE);
      assert.deepStrictEqual(recovered, []);
    });

    test('Enforces bounded Supabase timeout and returns 504 Gateway Timeout', async () => {
      const fastTimeoutAdapter = new SupabaseSmartListAdapter(db.createClient(USER_ALICE), { timeoutMs: 40 });
      db.fault = { type: 'timeout', delayMs: 250 };
      await assert.rejects(
        () => fastTimeoutAdapter.getRoutines(USER_ALICE),
        err => err.statusCode === 504 && err.code === 'SUPABASE_TIMEOUT'
      );
      db.fault = null;
    });

    test('Maps RLS violation (42501) cleanly to 403 Forbidden', async () => {
      db.fault = { type: 'rls' };
      await assert.rejects(
        () => aliceAdapter.addRoutine(USER_ALICE, { title: 'Blocked by RLS' }),
        err => err.statusCode === 403 && err.code === '42501'
      );
      db.fault = null;
    });
  });

  // ==========================================================================
  // 5. Persistence After Refresh, Express API & Analytics Integration
  // ==========================================================================
  describe('5. Persistence After Refresh & Express API Multi-User Integration', () => {
    test('Data persists cleanly when creating a brand-new adapter instance (simulated refresh/cold start)', async () => {
      const created = await aliceAdapter.addRoutine(USER_ALICE, { title: 'Hydrate 3L' });
      await aliceAdapter.setRoutineStatus(USER_ALICE, { routineId: created.id, date: '2026-12-01', status: 'completed' });
      await aliceAdapter.saveSettings(USER_ALICE, { dailySummaryTime: '21:45', timezone: 'America/New_York' });
      await aliceAdapter.carryForward(USER_ALICE, { date: '2026-12-01', decision: 'no' });

      // Brand new adapter instance (zero shared in-memory state)
      const freshAdapter = new SupabaseSmartListAdapter(db.createClient(USER_ALICE));
      const routines = await freshAdapter.getRoutines(USER_ALICE);
      const comps = await freshAdapter.getCompletions(USER_ALICE, '2026-12-01');
      const report = await freshAdapter.getReport(USER_ALICE, '2026-12-01');
      const settings = await freshAdapter.getSettings(USER_ALICE);

      assert.strictEqual(routines.length, 1);
      assert.strictEqual(routines[0].title, 'Hydrate 3L');
      assert.strictEqual(comps[0].status, 'completed');
      assert.strictEqual(report.carryForwardDecision, 'no');
      assert.strictEqual(settings.dailySummaryTime, '21:45');
    });

    test('Degrades gracefully on unmigrated 004 columns (timezone/status_badge/closing_statement) and trims SUPABASE_URL whitespace', async () => {
      // Simulate production missing timezone / status_badge / closing_statement columns (PGRST204)
      const legacyClient = db.createClient(USER_ALICE);
      const origFrom = legacyClient.from.bind(legacyClient);
      legacyClient.from = (table) => {
        const qb = origFrom(table);
        const origUpsert = qb.upsert.bind(qb);
        qb.upsert = (payload, opts) => {
          const row = Array.isArray(payload) ? payload[0] : payload;
          if (table === 'smart_routine_settings' && Object.prototype.hasOwnProperty.call(row, 'timezone')) {
            return {
              select: () => ({
                single: async () => ({ data: null, error: { code: 'PGRST204', message: "Could not find the 'timezone' column" } })
              })
            };
          }
          if (table === 'smart_routine_reports' && Object.prototype.hasOwnProperty.call(row, 'status_badge')) {
            return {
              select: () => ({
                maybeSingle: async () => ({ data: null, error: { code: '42703', message: 'column "status_badge" does not exist' } })
              })
            };
          }
          return origUpsert(payload, opts);
        };
        return qb;
      };

      const resilientAdapter = new SupabaseSmartListAdapter(legacyClient);
      const savedSettings = await resilientAdapter.saveSettings(USER_ALICE, { dailySummaryTime: '20:00', timezone: 'Asia/Kolkata' });
      assert.strictEqual(savedSettings.dailySummaryTime, '20:00');
      const savedReport = await resilientAdapter.saveReport(USER_ALICE, { date: '2026-12-02', completedRoutines: ['H1'], incompleteRoutines: [] });
      assert.strictEqual(savedReport.completionRate, 100);

      // Verify /api/config trims leading/trailing whitespace from Vercel env vars
      const origUrl = process.env.SUPABASE_URL;
      const origKey = process.env.SUPABASE_ANON_KEY;
      try {
        process.env.SUPABASE_URL = '\thttps://liucmamlownxfshnaxtc.supabase.co  ';
        process.env.SUPABASE_ANON_KEY = '  eyJ.test.key  ';
        const app = require('../server');
        const cfgRes = await dispatchExpress(app, { method: 'GET', url: '/api/config' });
        assert.strictEqual(cfgRes.status, 200);
        assert.strictEqual(cfgRes.json.supabaseUrl, 'https://liucmamlownxfshnaxtc.supabase.co');
        assert.strictEqual(cfgRes.json.supabaseAnonKey, 'eyJ.test.key');
      } finally {
        if (origUrl === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = origUrl;
        if (origKey === undefined) delete process.env.SUPABASE_ANON_KEY; else process.env.SUPABASE_ANON_KEY = origKey;
      }
    });

    test('Express /api/smart-lists/* and /api/analytics/productivity read/write authoritative SupabaseSmartListAdapter per user', async () => {
      const app = require('../server');
      const sharedClientAdapter = new SupabaseSmartListAdapter(db.createClient(null));
      setSmartListStore(sharedClientAdapter, 'supabase-test');
      setStorage({
        async getAllTasks(uid) {
          return uid === USER_ALICE
            ? [{ id: 't1', title: 'Ship Adapter', completed: true, dueDate: '2026-12-02', category: 'Work' }]
            : [];
        }
      }, 'mock');

      const aliceAuth = { authorization: `Bearer mock-user:${USER_ALICE}` };
      const bobAuth = { authorization: `Bearer mock-user:${USER_BOB}` };

      // Alice creates routine via Express API
      const createRes = await dispatchExpress(app, {
        method: 'POST',
        url: '/api/smart-lists/routines',
        headers: aliceAuth,
        body: { title: 'Daily Code Review' }
      });
      assert.strictEqual(createRes.status, 201);
      const routineId = createRes.json.id;

      // Duplicate submission via Express API returns 409
      const dupRes = await dispatchExpress(app, {
        method: 'POST',
        url: '/api/smart-lists/routines',
        headers: aliceAuth,
        body: { title: 'daily code review' }
      });
      assert.strictEqual(dupRes.status, 409);

      // Alice completes routine for 2026-12-02
      const statusRes = await dispatchExpress(app, {
        method: 'PATCH',
        url: '/api/smart-lists/completions/status',
        headers: aliceAuth,
        body: { routineId, date: '2026-12-02', status: 'completed' }
      });
      assert.strictEqual(statusRes.status, 200);
      assert.strictEqual(statusRes.json.record.status, 'completed');

      // Bob sees 0 routines and 0% streaks
      const bobListRes = await dispatchExpress(app, {
        method: 'GET',
        url: '/api/smart-lists/routines',
        headers: bobAuth
      });
      assert.strictEqual(bobListRes.status, 200);
      assert.deepStrictEqual(bobListRes.json, []);

      // Alice's streaks & /api/analytics/productivity reflect authoritative Supabase Smart Lists + Tasks
      const [streaksRes, analyticsRes] = await Promise.all([
        dispatchExpress(app, { method: 'GET', url: '/api/smart-lists/streaks?date=2026-12-02', headers: aliceAuth }),
        dispatchExpress(app, { method: 'GET', url: '/api/analytics/productivity?refDate=2026-12-02', headers: aliceAuth })
      ]);
      assert.strictEqual(streaksRes.status, 200);
      assert.strictEqual(streaksRes.json.currentStreak, 1);
      assert.strictEqual(analyticsRes.status, 200);
      assert.strictEqual(analyticsRes.json.taskMetrics.completed, 1);
      assert.strictEqual(analyticsRes.json.routineMetrics.currentStreak, 1);
      assert.strictEqual(analyticsRes.json.routineMetrics.todayCompletionRate, 100);
    });
  });

  // ==========================================================================
  // 6. Cron / DailyReportScheduler Compatibility & 10-Day Retention
  // ==========================================================================
  describe('6. Cron, DailyReportScheduler & 10-Day Retention Compatibility', () => {
    test('DailyReportScheduler.processTickSupabase generates reports readable by SupabaseSmartListAdapter without duplicates', async () => {
      const r1 = await aliceAdapter.addRoutine(USER_ALICE, {
        title: 'Morning Stretch',
        createdAt: '2026-11-29T08:00:00.000Z'
      });
      await aliceAdapter.saveSettings(USER_ALICE, {
        dailySummaryEnabled: true,
        dailySummaryTime: '22:00',
        timezone: 'UTC'
      });
      await aliceAdapter.setRoutineStatus(USER_ALICE, {
        routineId: r1.id,
        date: '2026-11-30',
        status: 'completed'
      });

      const serviceClient = db.createClient(null);
      const tickRes = await DailyReportScheduler.processTickSupabase({
        supabase: serviceClient,
        now: new Date('2026-12-01T22:30:00.000Z'),
        userId: USER_ALICE
      });
      assert.ok(tickRes.reconciledReports >= 2, 'Cron should generate reports for missed past day + today');

      // Adapter reads the exact cron-generated reports seamlessly
      const reports = await aliceAdapter.getReports(USER_ALICE);
      const nov30 = reports.find(rep => rep.date === '2026-11-30');
      assert.ok(nov30, 'Nov 30 cron report must be readable via adapter');
      assert.strictEqual(nov30.completionRate, 100);
      assert.strictEqual(nov30.status, 'Fully Completed');

      // Subsequent reconcileDailyReports is idempotent (0 duplicates created)
      const secondReconcile = await aliceAdapter.reconcileDailyReports(USER_ALICE, {
        now: new Date('2026-12-01T22:35:00.000Z'),
        timezone: 'UTC'
      });
      assert.strictEqual(secondReconcile.reconciledCount, 0);
    });

    test('Enforces 10-day history retention cleanly per user without affecting other users', async () => {
      await bobAdapter.saveReport(USER_BOB, { date: '2026-11-01', completedRoutines: ['Bob'], incompleteRoutines: [] });
      for (let day = 1; day <= 13; day++) {
        const d = `2026-11-${String(day).padStart(2, '0')}`;
        await aliceAdapter.saveReport(USER_ALICE, { date: d, completedRoutines: ['H1'], incompleteRoutines: [] });
      }
      const aliceReports = await aliceAdapter.getReports(USER_ALICE);
      assert.strictEqual(aliceReports.length, 10);
      assert.strictEqual(aliceReports[0].date, '2026-11-13');
      assert.strictEqual(aliceReports[9].date, '2026-11-04');
      assert.strictEqual((await bobAdapter.getReports(USER_BOB)).length, 1, 'Bob reports must remain untouched');
    });
  });

  // ==========================================================================
  // 7. Migration 010 & data/smart_lists.json Integrity
  // ==========================================================================
  describe('7. Migration 010 Safety & Local JSON Integrity', () => {
    test('data/smart_lists.json is completely unmodified and Migration 010 is idempotent & transaction-wrapped', () => {
      const diff = execFileSync('git', ['diff', '--', 'data/smart_lists.json'], { cwd: ROOT_DIR, encoding: 'utf8' });
      assert.strictEqual(diff.trim(), '', 'data/smart_lists.json must remain untouched');

      const mig010 = fs.readFileSync(path.join(ROOT_DIR, 'scripts', '010_smart_lists_adapter_columns.sql'), 'utf8');
      assert.ok(mig010.includes('BEGIN;') && mig010.includes('COMMIT;'));
      assert.ok(mig010.includes('ADD COLUMN IF NOT EXISTS start_date DATE'));
      assert.ok(mig010.includes('ADD COLUMN IF NOT EXISTS end_date DATE'));
      assert.ok(mig010.includes('ADD COLUMN IF NOT EXISTS recurrence VARCHAR(20)'));
      assert.ok(mig010.includes('Non-Destructive Rollback Plan'));
    });

    test('Migration 010 hardening: project marker, independent schema convergence, conflict aborts, safe index drop & non-FORCE RLS verification', () => {
      const raw010 = fs.readFileSync(path.join(ROOT_DIR, 'scripts', '010_smart_lists_adapter_columns.sql'), 'utf8');
      const stripSqlComments = (sql) => sql.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--.*$/gm, '');
      const sql010 = stripSqlComments(raw010);

      // 1. Predecessor docs, staging marker immediately after BEGIN, disclaimer, and honest rollback notes
      assert.match(raw010, /004_daily_report_scheduler_schema\.sql \(explicitly excluded; NOT required\)/i);
      assert.match(raw010, /006_smart_routine_deletion_safety\.sql \(explicitly excluded; NOT required\)/i);
      assert.match(raw010, /Migrations 007–009 \(excluded\)/i);
      assert.match(raw010, /operator[\s\S]*assertions? within PostgreSQL only[\s\S]*NOT authoritative Supabase[\s\S]*project detection/i);
      assert.doesNotMatch(raw010, /(postgres:\/\/|postgresql:\/\/|eyJ[A-Za-z0-9_-]{10,}|sb_secret_|sbp_)/i);
      assert.match(sql010, /\bBEGIN;\s*SET LOCAL taskly\.target_project_ref = 'dhuxdiqtxdogsmdbgpzd';/i);
      assert.match(sql010, /c_forbidden_prod_ref CONSTANT TEXT := 'liucmamlownxfshnaxtc';/);
      assert.match(sql010, /NOTIFY pgrst,\s*'reload schema';\s*COMMIT;/i);
      assert.doesNotMatch(sql010, /FORCE ROW LEVEL SECURITY/i);
      assert.match(raw010, /NOT automatically reversible/i);
      assert.match(raw010, /do NOT perform a complete rollback/i);

      // 2. Column verification, CHECK definition checks, pre-drop index safety checks, and 4-table RLS/ACL verification
      assert.match(sql010, /Migration 010 conflict on public\.smart_routines\.%/);
      assert.match(sql010, /Migration 010 conflict on public\.smart_routine_reports\.%/);
      assert.match(sql010, /Migration 010 conflict on public\.smart_routine_settings\.%/);
      assert.match(sql010, /c\.conname = 'chk_smart_routines_recurrence'[\s\S]*Migration 010 conflict: Constraint chk_smart_routines_recurrence/);
      assert.match(sql010, /c\.conname = 'chk_smart_routines_date_range'[\s\S]*Migration 010 conflict: Constraint chk_smart_routines_date_range/);
      assert.match(sql010, /c\.relname = 'idx_smart_completions_user_routine_date'[\s\S]*v_is_constraint_owned IS DISTINCT FROM false[\s\S]*DROP INDEX IF EXISTS public\.idx_smart_completions_user_routine_date;/i);
      assert.match(sql010, /v_rls_forced IS DISTINCT FROM false[\s\S]*Preserve non-FORCE RLS design failed/);

      // Behavioral model mirroring Migration 010 checks
      const EXPECTED_REF = 'dhuxdiqtxdogsmdbgpzd';
      const FORBIDDEN_PROD = 'liucmamlownxfshnaxtc';
      const clean = (v) => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);

      const normalizeDefault = (val, isBool = false) => {
        if (val == null) return null;
        const stripped = String(val)
          .replace(/\s*::\s*(character varying|varchar|text|jsonb|date|timestamptz|timestamp with time zone)\s*/gi, '')
          .trim();
        if (stripped.toLowerCase() === 'null') return null;
        return isBool ? stripped.toLowerCase() : stripped;
      };

      const EXPECTED_COLUMNS = {
        smart_routines: [
          { name: 'start_date', udt: 'date', maxLen: null, nullable: 'YES', defaultNorm: null },
          { name: 'end_date', udt: 'date', maxLen: null, nullable: 'YES', defaultNorm: null },
          { name: 'recurrence', udt: 'varchar', maxLen: 20, nullable: 'NO', defaultNorm: "'daily'" },
          { name: 'deleted_at', udt: 'timestamptz', maxLen: null, nullable: 'YES', defaultNorm: null }
        ],
        smart_routine_reports: [
          { name: 'status_badge', udt: 'varchar', maxLen: 50, nullable: 'YES', defaultNorm: "'Not Started'" },
          { name: 'closing_statement', udt: 'text', maxLen: null, nullable: 'YES', defaultNorm: null },
          { name: 'is_reconciled', udt: 'bool', maxLen: null, nullable: 'NO', defaultNorm: 'false' },
          { name: 'routines_snapshot', udt: 'jsonb', maxLen: null, nullable: 'NO', defaultNorm: "'[]'" }
        ],
        smart_routine_settings: [
          { name: 'timezone', udt: 'varchar', maxLen: 50, nullable: 'NO', defaultNorm: "'UTC'" },
          { name: 'deleted_report_dates', udt: 'jsonb', maxLen: null, nullable: 'NO', defaultNorm: "'[]'" }
        ]
      };

      const simulateMigration010 = (state) => {
        const next = structuredClone(state);
        // 0A. Transaction marker & environment guard
        const tEnv = clean(next.settings?.['taskly.env'])?.toLowerCase() || null;
        const aEnv = clean(next.settings?.['app.environment'])?.toLowerCase() || null;
        if (tEnv === 'production' || aEnv === 'production'
            || (tEnv !== null && tEnv !== 'staging')
            || (aEnv !== null && aEnv !== 'staging')) {
          throw new Error('ENV_LOCK_REJECTED');
        }
        const refs = {
          target: clean(next.settings?.['taskly.target_project_ref']),
          expected: clean(next.settings?.['taskly.expected_supabase_ref']),
          app: clean(next.settings?.['app.supabase_project_ref']),
          sb: clean(next.settings?.['supabase.project_ref'])
        };
        if (Object.values(refs).includes(FORBIDDEN_PROD)) throw new Error('FORBIDDEN_PRODUCTION_REF');
        const resolved = refs.target || refs.expected || refs.app || refs.sb;
        if (!resolved) throw new Error('MISSING_PROJECT_ASSERTION');
        if (Object.values(refs).some((r) => r !== null && r !== EXPECTED_REF)) {
          throw new Error('PROJECT_ASSERTION_MISMATCH');
        }

        // 0B. Prerequisite tables & applied 003/004-streak/005 columns (excluded scheduler/006 NOT required)
        for (const tbl of ['smart_routines', 'smart_routine_completions', 'smart_routine_reports', 'smart_routine_settings']) {
          if (!next.tables?.[tbl]) throw new Error(`MISSING_TABLE:${tbl}`);
        }
        const prereqCols = [
          ['smart_routine_completions', 'status'],
          ['smart_routine_reports', 'is_streak_qualified'],
          ['smart_routine_completions', 'original_date'],
          ['smart_routine_settings', 'streak_reset_at'],
          ['smart_routine_completions', 'title_override']
        ];
        for (const [tbl, col] of prereqCols) {
          if (!next.columns?.[tbl]?.[col]) throw new Error(`MISSING_PREREQ_COL:${tbl}.${col}`);
        }

        // Sections 1-3: Add columns idempotently & verify exact types/maxLen/nullability/defaults
        for (const [tbl, specs] of Object.entries(EXPECTED_COLUMNS)) {
          for (const spec of specs) {
            if (!next.columns[tbl][spec.name]) {
              next.columns[tbl][spec.name] = {
                udt: spec.udt,
                maxLen: spec.maxLen,
                nullable: spec.nullable,
                defaultValue: spec.defaultNorm
              };
            }
            const actual = next.columns[tbl][spec.name];
            const actualDef = normalizeDefault(actual.defaultValue, spec.udt === 'bool');
            if (actual.udt !== spec.udt
                || (spec.maxLen !== null && actual.maxLen !== spec.maxLen)
                || actual.nullable !== spec.nullable
                || actualDef !== spec.defaultNorm) {
              throw new Error(`COLUMN_CONFLICT:${tbl}.${spec.name}`);
            }
          }
        }

        // Section 1 constraints
        const normConstraint = (def, extraTypes = '') => String(def || '')
          .toLowerCase()
          .replace(new RegExp(`::(character varying|varchar|text${extraTypes ? '|' + extraTypes : ''})(\\[\\])?`, 'g'), '')
          .replace(/["()\s]/g, '');

        const recCon = next.constraints?.chk_smart_routines_recurrence;
        if (!recCon) {
          next.constraints.chk_smart_routines_recurrence = {
            contype: 'c',
            validated: true,
            def: "CHECK (((recurrence)::text = ANY ((ARRAY['daily'::character varying, 'once'::character varying])::text[])))"
          };
        } else {
          const n = normConstraint(recCon.def);
          const allowed = new Set([
            "checkrecurrence=anyarray['daily','once']",
            "checkrecurrence=anyarray['once','daily']",
            "checkrecurrencein'daily','once'",
            "checkrecurrencein'once','daily'"
          ]);
          if (recCon.contype !== 'c' || recCon.validated !== true || !allowed.has(n)) {
            throw new Error('CONSTRAINT_CONFLICT:chk_smart_routines_recurrence');
          }
        }

        const rngCon = next.constraints?.chk_smart_routines_date_range;
        if (!rngCon) {
          next.constraints.chk_smart_routines_date_range = {
            contype: 'c',
            validated: true,
            def: 'CHECK (((end_date IS NULL) OR (start_date IS NULL) OR (end_date >= start_date)))'
          };
        } else {
          const n = normConstraint(rngCon.def, 'date');
          const allowed = new Set([
            'checkend_dateisnullorstart_dateisnullorend_date>=start_date',
            'checkstart_dateisnullorend_dateisnullorend_date>=start_date',
            'checkend_dateisnullorstart_dateisnullorstart_date<=end_date',
            'checkstart_dateisnullorend_dateisnullorstart_date<=end_date'
          ]);
          if (rngCon.contype !== 'c' || rngCon.validated !== true || !allowed.has(n)) {
            throw new Error('CONSTRAINT_CONFLICT:chk_smart_routines_date_range');
          }
        }

        // Section 4: Verify idx_smart_completions_user_routine_date BEFORE dropping
        const redIdx = next.indexes?.idx_smart_completions_user_routine_date;
        if (redIdx) {
          if (redIdx.relkind !== 'i' || redIdx.schema !== 'public' || redIdx.table !== 'smart_routine_completions'
              || redIdx.unique !== false || redIdx.primary !== false || redIdx.hasExpr !== false || redIdx.hasPred !== false
              || (redIdx.cols || []).join(',') !== 'user_id,routine_id,date'
              || redIdx.constraintOwned !== false) {
            throw new Error('REDUNDANT_INDEX_CONFLICT');
          }
          const canonUq = next.constraints?.uq_smart_completions_user_routine_date;
          if (!canonUq || canonUq.contype !== 'u' || canonUq.validated !== true
              || (canonUq.cols || []).join(',') !== 'user_id,routine_id,date') {
            throw new Error('CANONICAL_UNIQUE_CONSTRAINT_MISSING');
          }
          delete next.indexes.idx_smart_completions_user_routine_date;
        }

        // Section 6: Verify idx_smart_routines_user_active, non-FORCE RLS, 16 policies, and ACLs
        const activeIdx = next.indexes?.idx_smart_routines_user_active;
        if (!activeIdx || activeIdx.table !== 'smart_routines' || !activeIdx.valid || !activeIdx.ready
            || activeIdx.hasExpr || !activeIdx.hasPred
            || normConstraint(activeIdx.pred) !== 'deleted_atisnull'
            || (activeIdx.cols || []).join(',') !== 'user_id,order_index,created_at'
            || (activeIdx.descFlags || []).join(',') !== 'false,false,false') {
          throw new Error('ACTIVE_INDEX_POSTCHECK_FAILED');
        }

        for (const tbl of ['smart_routines', 'smart_routine_completions', 'smart_routine_reports', 'smart_routine_settings']) {
          const rls = next.rls?.[tbl];
          if (!rls || rls.enabled !== true) throw new Error(`RLS_NOT_ENABLED:${tbl}`);
          if (rls.forced !== false) throw new Error(`FORCE_RLS_FORBIDDEN:${tbl}`);
          const pols = next.policies?.[tbl] || [];
          if (pols.length !== 4 || pols.some((p) => p.roles.join(',') !== 'authenticated' || !/auth\.uid\(\)=user_id|user_id=auth\.uid\(\)/.test(p.exprNormalized))) {
            throw new Error(`POLICY_CHECK_FAILED:${tbl}`);
          }
          const acl = next.acls?.[tbl];
          if (!acl || (acl.authenticated || []).slice().sort().join(',') !== 'DELETE,INSERT,SELECT,UPDATE'
              || acl.grantableCount > 0 || acl.unauthCount > 0) {
            throw new Error(`ACL_CHECK_FAILED:${tbl}`);
          }
        }
        next.reloadedSchema = true;
        return next;
      };

      const makePolicySet = (prefix) => [
        { name: `${prefix}_select_policy`, roles: ['authenticated'], exprNormalized: '(auth.uid()=user_id)' },
        { name: `${prefix}_insert_policy`, roles: ['authenticated'], exprNormalized: '(auth.uid()=user_id)' },
        { name: `${prefix}_update_policy`, roles: ['authenticated'], exprNormalized: '(auth.uid()=user_id)' },
        { name: `${prefix}_delete_policy`, roles: ['authenticated'], exprNormalized: '(auth.uid()=user_id)' }
      ];

      const validStagingState = () => ({
        settings: { 'taskly.target_project_ref': 'dhuxdiqtxdogsmdbgpzd' },
        tables: { smart_routines: true, smart_routine_completions: true, smart_routine_reports: true, smart_routine_settings: true },
        columns: {
          smart_routines: {},
          smart_routine_completions: { status: { udt: 'varchar' }, original_date: { udt: 'date' }, title_override: { udt: 'text' } },
          smart_routine_reports: { is_streak_qualified: { udt: 'bool' } },
          smart_routine_settings: { streak_reset_at: { udt: 'timestamptz' } }
        },
        constraints: {
          uq_smart_completions_user_routine_date: { contype: 'u', validated: true, cols: ['user_id', 'routine_id', 'date'] }
        },
        indexes: {
          idx_smart_completions_user_routine_date: {
            relkind: 'i',
            schema: 'public',
            table: 'smart_routine_completions',
            unique: false,
            primary: false,
            hasExpr: false,
            hasPred: false,
            cols: ['user_id', 'routine_id', 'date'],
            constraintOwned: false
          },
          idx_smart_routines_user_active: {
            table: 'smart_routines',
            valid: true,
            ready: true,
            hasExpr: false,
            hasPred: true,
            pred: '(deleted_at IS NULL)',
            cols: ['user_id', 'order_index', 'created_at'],
            descFlags: [false, false, false]
          }
        },
        rls: {
          smart_routines: { enabled: true, forced: false },
          smart_routine_completions: { enabled: true, forced: false },
          smart_routine_reports: { enabled: true, forced: false },
          smart_routine_settings: { enabled: true, forced: false }
        },
        policies: {
          smart_routines: makePolicySet('smart_routines'),
          smart_routine_completions: makePolicySet('smart_completions'),
          smart_routine_reports: makePolicySet('smart_reports'),
          smart_routine_settings: makePolicySet('smart_settings')
        },
        acls: {
          smart_routines: { authenticated: ['DELETE', 'INSERT', 'SELECT', 'UPDATE'], grantableCount: 0, unauthCount: 0 },
          smart_routine_completions: { authenticated: ['DELETE', 'INSERT', 'SELECT', 'UPDATE'], grantableCount: 0, unauthCount: 0 },
          smart_routine_reports: { authenticated: ['DELETE', 'INSERT', 'SELECT', 'UPDATE'], grantableCount: 0, unauthCount: 0 },
          smart_routine_settings: { authenticated: ['DELETE', 'INSERT', 'SELECT', 'UPDATE'], grantableCount: 0, unauthCount: 0 }
        }
      });

      // A. First run (even without excluded 004_scheduler/006!) + idempotent second run succeed
      const afterFirst = simulateMigration010(validStagingState());
      assert.strictEqual(afterFirst.reloadedSchema, true);
      assert.strictEqual(afterFirst.indexes.idx_smart_completions_user_routine_date, undefined);
      assert.strictEqual(afterFirst.columns.smart_routine_reports.status_badge.defaultValue, "'Not Started'");
      assert.strictEqual(afterFirst.columns.smart_routine_settings.timezone.defaultValue, "'UTC'");

      // Re-run with PostgreSQL type casts preserved in defaults succeeds cleanly
      afterFirst.columns.smart_routine_reports.status_badge.defaultValue = "'Not Started'::character varying";
      afterFirst.columns.smart_routine_reports.routines_snapshot.defaultValue = "'[]'::jsonb";
      afterFirst.columns.smart_routine_settings.timezone.defaultValue = "'UTC'::character varying";
      const afterSecond = simulateMigration010(afterFirst);
      assert.strictEqual(afterSecond.reloadedSchema, true);

      // B. Wrong / production project assertions fail closed
      assert.throws(() => simulateMigration010({ ...validStagingState(), settings: {} }), /MISSING_PROJECT_ASSERTION/);
      assert.throws(() => simulateMigration010({
        ...validStagingState(),
        settings: { 'taskly.target_project_ref': 'liucmamlownxfshnaxtc' }
      }), /FORBIDDEN_PRODUCTION_REF/);
      assert.throws(() => simulateMigration010({
        ...validStagingState(),
        settings: { 'taskly.target_project_ref': 'dhuxdiqtxdogsmdbgpzd', 'supabase.project_ref': 'otherref' }
      }), /PROJECT_ASSERTION_MISMATCH/);
      assert.throws(() => simulateMigration010({
        ...validStagingState(),
        settings: { 'taskly.target_project_ref': 'dhuxdiqtxdogsmdbgpzd', 'taskly.env': 'production' }
      }), /ENV_LOCK_REJECTED/);

      // C. Missing prerequisites fail closed
      const missingTbl = validStagingState();
      missingTbl.tables.smart_routine_settings = false;
      assert.throws(() => simulateMigration010(missingTbl), /MISSING_TABLE:smart_routine_settings/);

      const missingPreCol = validStagingState();
      delete missingPreCol.columns.smart_routine_completions.title_override;
      assert.throws(() => simulateMigration010(missingPreCol), /MISSING_PREREQ_COL:smart_routine_completions\.title_override/);

      // D. Conflicting existing column definitions fail closed
      const badBadge = validStagingState();
      badBadge.columns.smart_routine_reports.status_badge = { udt: 'varchar', maxLen: 50, nullable: 'YES', defaultValue: "'Pending'::character varying" };
      assert.throws(() => simulateMigration010(badBadge), /COLUMN_CONFLICT:smart_routine_reports\.status_badge/);

      const badTz = validStagingState();
      badTz.columns.smart_routine_settings.timezone = { udt: 'text', maxLen: null, nullable: 'NO', defaultValue: "'UTC'" };
      assert.throws(() => simulateMigration010(badTz), /COLUMN_CONFLICT:smart_routine_settings\.timezone/);

      // E. Conflicting same-name CHECK constraints fail closed
      const badRecCon = validStagingState();
      badRecCon.constraints.chk_smart_routines_recurrence = {
        contype: 'c',
        validated: true,
        def: "CHECK ((recurrence)::text = ANY (ARRAY['daily'::text, 'weekly'::text]))"
      };
      assert.throws(() => simulateMigration010(badRecCon), /CONSTRAINT_CONFLICT:chk_smart_routines_recurrence/);

      const badRangeCon = validStagingState();
      badRangeCon.constraints.chk_smart_routines_date_range = {
        contype: 'c',
        validated: true,
        def: 'CHECK ((end_date > start_date))'
      };
      assert.throws(() => simulateMigration010(badRangeCon), /CONSTRAINT_CONFLICT:chk_smart_routines_date_range/);

      // F. Unexpected index definitions refuse DROP INDEX
      const constraintOwnedIdx = validStagingState();
      constraintOwnedIdx.indexes.idx_smart_completions_user_routine_date.constraintOwned = true;
      assert.throws(() => simulateMigration010(constraintOwnedIdx), /REDUNDANT_INDEX_CONFLICT/);

      const uniqueIdx = validStagingState();
      uniqueIdx.indexes.idx_smart_completions_user_routine_date.unique = true;
      assert.throws(() => simulateMigration010(uniqueIdx), /REDUNDANT_INDEX_CONFLICT/);

      const partialIdx = validStagingState();
      partialIdx.indexes.idx_smart_completions_user_routine_date.hasPred = true;
      assert.throws(() => simulateMigration010(partialIdx), /REDUNDANT_INDEX_CONFLICT/);

      const wrongColsIdx = validStagingState();
      wrongColsIdx.indexes.idx_smart_completions_user_routine_date.cols = ['date', 'user_id', 'routine_id'];
      assert.throws(() => simulateMigration010(wrongColsIdx), /REDUNDANT_INDEX_CONFLICT/);

      // G. FORCE RLS, weakened policy, or excess grant fails post-verification
      const forceRls = validStagingState();
      forceRls.rls.smart_routines.forced = true;
      assert.throws(() => simulateMigration010(forceRls), /FORCE_RLS_FORBIDDEN:smart_routines/);

      const weakPol = validStagingState();
      weakPol.policies.smart_routine_reports[0].exprNormalized = 'true';
      assert.throws(() => simulateMigration010(weakPol), /POLICY_CHECK_FAILED:smart_routine_reports/);

      const extraAcl = validStagingState();
      extraAcl.acls.smart_routine_settings.authenticated = ['DELETE', 'INSERT', 'SELECT', 'TRIGGER', 'UPDATE'];
      assert.throws(() => simulateMigration010(extraAcl), /ACL_CHECK_FAILED:smart_routine_settings/);
    });
  });

  // ==========================================================================
  // 8. Migration 010 Persistence: Dates, Recurrence, Snapshots & Deleted Reports
  // ==========================================================================
  describe('8. Migration 010 Column Persistence (Recurrence, Dates, Snapshots & Deleted Tombstones)', () => {
    test('addRoutine and updateRoutine persist start_date, end_date, recurrence and reject invalid recurrence/ranges', async () => {
      const created = await aliceAdapter.addRoutine(USER_ALICE, {
        title: 'Sprint Goal',
        orderIndex: 0,
        startDate: '2026-12-03',
        endDate: '2026-12-05',
        recurrence: 'once'
      });
      assert.strictEqual(created.recurrence, 'once');
      assert.strictEqual(created.startDate, '2026-12-03');
      assert.strictEqual(created.endDate, '2026-12-05');

      const rawRow = db.tables.smart_routines.find(r => r.id === created.id);
      assert.strictEqual(rawRow.start_date, '2026-12-03');
      assert.strictEqual(rawRow.end_date, '2026-12-05');
      assert.strictEqual(rawRow.recurrence, 'once');

      // Reload with fresh adapter instance & isolate Bob
      const reloaded = new SupabaseSmartListAdapter(db.createClient(USER_ALICE));
      const aliceList = await reloaded.getRoutines(USER_ALICE);
      assert.strictEqual(aliceList[0].startDate, '2026-12-03');
      assert.strictEqual(aliceList[0].endDate, '2026-12-05');
      assert.strictEqual(aliceList[0].recurrence, 'once');
      assert.strictEqual((await bobAdapter.getRoutines(USER_BOB)).length, 0);

      // updateRoutine updates date range & recurrence persistently
      const updated = await reloaded.updateRoutine(USER_ALICE, created.id, {
        endDate: '2026-12-10',
        recurrence: 'daily'
      });
      assert.strictEqual(updated.endDate, '2026-12-10');
      assert.strictEqual(updated.recurrence, 'daily');
      const rawUpdated = db.tables.smart_routines.find(r => r.id === created.id);
      assert.strictEqual(rawUpdated.end_date, '2026-12-10');
      assert.strictEqual(rawUpdated.recurrence, 'daily');

      // Invalid recurrence must fail with 400 and never silently substitute 'daily'
      await assert.rejects(
        () => aliceAdapter.addRoutine(USER_ALICE, { title: 'Bad Rec', recurrence: 'weekly' }),
        err => err.statusCode === 400
      );
      await assert.rejects(
        () => aliceAdapter.addRoutine(USER_ALICE, { title: 'Bad Dates', startDate: '2026-12-10', endDate: '2026-12-05' }),
        err => err.statusCode === 400
      );
    });

    test('saveReport persists is_reconciled and JSONB routines_snapshot on (user_id,date) upserts', async () => {
      const snapshot1 = [{ id: 'r1', title: 'Read', completed: false, status: 'incomplete' }];
      const saved1 = await aliceAdapter.saveReport(USER_ALICE, {
        date: '2026-12-03',
        totalRoutines: 1,
        completedRoutines: [],
        incompleteRoutines: ['Read'],
        routinesSnapshot: snapshot1,
        isReconciled: false
      });
      assert.strictEqual(saved1.isReconciled, false);
      assert.deepStrictEqual(saved1.routinesSnapshot, snapshot1);

      const snapshot2 = [{ id: 'r1', title: 'Read', completed: true, status: 'completed' }];
      await aliceAdapter.saveReport(USER_ALICE, {
        date: '2026-12-03',
        totalRoutines: 1,
        completedRoutines: ['Read'],
        incompleteRoutines: [],
        routinesSnapshot: snapshot2,
        isReconciled: true
      });

      const rawReports = db.tables.smart_routine_reports.filter(r => r.user_id === USER_ALICE && r.date === '2026-12-03');
      assert.strictEqual(rawReports.length, 1, 'Upsert on (user_id,date) must keep 1 row');
      assert.strictEqual(rawReports[0].is_reconciled, true);
      assert.deepStrictEqual(rawReports[0].routines_snapshot, snapshot2);

      const reloadedReport = await (new SupabaseSmartListAdapter(db.createClient(USER_ALICE))).getReport(USER_ALICE, '2026-12-03');
      assert.strictEqual(reloadedReport.isReconciled, true);
      assert.deepStrictEqual(reloadedReport.routinesSnapshot, snapshot2);
    });

    test('saveSettings and deleteReport persist deleted_report_dates safely under concurrency and block report resurrection', async () => {
      await aliceAdapter.addRoutine(USER_ALICE, { title: 'Stretch', createdAt: '2026-11-28T00:00:00Z' });
      const repDec1 = await aliceAdapter.saveReport(USER_ALICE, { date: '2026-12-01', completedRoutines: ['Stretch'], incompleteRoutines: [] });
      const repDec2 = await aliceAdapter.saveReport(USER_ALICE, { date: '2026-12-02', completedRoutines: ['Stretch'], incompleteRoutines: [] });
      await aliceAdapter.saveSettings(USER_ALICE, { timezone: 'Asia/Kolkata', streakThreshold: 90 });

      // Concurrent deletion of Dec 1 & Dec 2 reports
      const [del1, del2] = await Promise.all([
        aliceAdapter.deleteReport(USER_ALICE, repDec1.id),
        aliceAdapter.deleteReport(USER_ALICE, repDec2.id)
      ]);
      assert.strictEqual(del1, true);
      assert.strictEqual(del2, true);

      const fresh = new SupabaseSmartListAdapter(db.createClient(USER_ALICE));
      const settingsAfterDel = await fresh.getSettings(USER_ALICE);
      assert.strictEqual(settingsAfterDel.timezone, 'Asia/Kolkata');
      assert.strictEqual(settingsAfterDel.streakThreshold, 90);
      assert.deepStrictEqual(settingsAfterDel.deletedReportDates, ['2026-12-01', '2026-12-02']);

      // Reconcile after reload must NOT regenerate deleted_report_dates entries
      await fresh.reconcileDailyReports(USER_ALICE, {
        now: new Date('2026-12-03T10:00:00Z'),
        localDate: '2026-12-03',
        startDate: '2026-12-01',
        endDate: '2026-12-02'
      });
      const reportsAfterReconcile = await fresh.getReports(USER_ALICE);
      assert.strictEqual(reportsAfterReconcile.length, 0, 'Deleted report dates must not reappear after reconcile');

      // Saving timezone later preserves deletedReportDates automatically
      const updatedSettings = await fresh.saveSettings(USER_ALICE, { timezone: 'Europe/London' });
      assert.strictEqual(updatedSettings.timezone, 'Europe/London');
      assert.deepStrictEqual(updatedSettings.deletedReportDates, ['2026-12-01', '2026-12-02']);
    });

    test('Degrades cleanly when optional 010 columns are absent (42703/PGRST204) without masking constraint errors', async () => {
      const legacyClient = db.createClient(USER_ALICE);
      const origFrom = legacyClient.from.bind(legacyClient);
      legacyClient.from = (table) => {
        const qb = origFrom(table);
        const origInsert = qb.insert.bind(qb);
        const origUpsert = qb.upsert.bind(qb);
        qb.insert = (payload) => {
          const row = Array.isArray(payload) ? payload[0] : payload;
          if (table === 'smart_routines' && Object.prototype.hasOwnProperty.call(row, 'start_date')) {
            return { select: () => ({ single: async () => ({ data: null, error: { code: 'PGRST204', message: "Could not find the 'start_date' column" } }) }) };
          }
          return origInsert(payload);
        };
        qb.upsert = (payload, opts) => {
          const row = Array.isArray(payload) ? payload[0] : payload;
          if (table === 'smart_routine_reports' && Object.prototype.hasOwnProperty.call(row, 'routines_snapshot')) {
            return { select: () => ({ maybeSingle: async () => ({ data: null, error: { code: '42703', message: 'column "routines_snapshot" does not exist' } }) }) };
          }
          return origUpsert(payload, opts);
        };
        return qb;
      };

      const legacyAdapter = new SupabaseSmartListAdapter(legacyClient);
      const added = await legacyAdapter.addRoutine(USER_ALICE, { title: 'Legacy Cols Routine', recurrence: 'once', endDate: '2026-12-04' });
      assert.strictEqual(added.recurrence, 'once');
      assert.strictEqual(added.endDate, '2026-12-04');
      const savedRep = await legacyAdapter.saveReport(USER_ALICE, { date: '2026-12-04', completedRoutines: ['A'], incompleteRoutines: [], routinesSnapshot: [{ id: 'x' }], isReconciled: true });
      assert.strictEqual(savedRep.isReconciled, true);
      assert.deepStrictEqual(savedRep.routinesSnapshot, [{ id: 'x' }]);
    });
  });

  // ==========================================================================
  // 9. Soft Deletion (deleted_at) & Historical Preservation Parity
  // ==========================================================================
  describe('9. Soft Deletion (deleted_at) & Historical Preservation Parity', () => {
    test('deleteRoutine sets deleted_at without physical deletion, preserves historical completions, and cleans future completions', async () => {
      const today = new Date().toISOString().slice(0, 10);
      const yesterdayDt = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
      const tomorrowDt = new Date(Date.now() + 86400000).toISOString().slice(0, 10);

      const trackedOps = [];
      const baseClient = db.createClient(USER_ALICE);
      const trackedClient = {
        auth: baseClient.auth,
        from(tableName) {
          const qb = baseClient.from(tableName);
          const origDelete = qb.delete.bind(qb);
          const origUpdate = qb.update.bind(qb);
          qb.delete = () => {
            trackedOps.push({ table: tableName, op: 'delete' });
            return origDelete();
          };
          qb.update = (payload) => {
            trackedOps.push({ table: tableName, op: 'update', payload });
            return origUpdate(payload);
          };
          return qb;
        }
      };

      const trackedAdapter = new SupabaseSmartListAdapter(trackedClient);
      const routine = await trackedAdapter.addRoutine(USER_ALICE, { title: 'Evening Meditation' });

      await trackedAdapter.setRoutineStatus(USER_ALICE, { routineId: routine.id, date: yesterdayDt, status: 'completed' });
      await trackedAdapter.setRoutineStatus(USER_ALICE, { routineId: routine.id, date: today, status: 'pending' });
      await trackedAdapter.setRoutineStatus(USER_ALICE, { routineId: routine.id, date: tomorrowDt, status: 'pending' });

      const deleted = await trackedAdapter.deleteRoutine(USER_ALICE, routine.id);
      assert.strictEqual(deleted, true);

      // 1. No physical deletion occurred on smart_routines; soft delete set deleted_at
      assert.strictEqual(
        trackedOps.some(o => o.table === 'smart_routines' && o.op === 'delete'),
        false,
        'Physical DELETE must never run on smart_routines'
      );
      assert.strictEqual(
        trackedOps.some(o => o.table === 'smart_routines' && o.op === 'update' && typeof o.payload.deleted_at === 'string'),
        true,
        'Soft-delete UPDATE must set deleted_at'
      );

      const storedRow = db.tables.smart_routines.find(r => r.id === routine.id);
      assert.ok(storedRow, 'Soft-deleted routine row must remain in smart_routines');
      assert.ok(storedRow.deleted_at, 'deleted_at timestamp must be populated');

      // 2. getRoutines excludes soft-deleted routine across fresh reads
      assert.strictEqual((await aliceAdapter.getRoutines(USER_ALICE)).some(r => r.id === routine.id), false);

      // 3. Historical completion (< today) is preserved; today & future completions are cleaned up
      const yesterdayComps = await aliceAdapter.getCompletions(USER_ALICE, yesterdayDt);
      assert.strictEqual(yesterdayComps.some(c => c.routineId === routine.id && c.status === 'completed'), true);
      const todayComps = await aliceAdapter.getCompletions(USER_ALICE, today);
      assert.strictEqual(todayComps.some(c => c.routineId === routine.id), false);
      const tomorrowComps = await aliceAdapter.getCompletions(USER_ALICE, tomorrowDt);
      assert.strictEqual(tomorrowComps.some(c => c.routineId === routine.id), false);

      // 4. Repeated deletion is idempotent and leaves original deleted_at + history intact
      const originalDeletedAt = storedRow.deleted_at;
      const secondDelete = await trackedAdapter.deleteRoutine(USER_ALICE, routine.id);
      assert.strictEqual(secondDelete, false);
      assert.strictEqual(db.tables.smart_routines.find(r => r.id === routine.id).deleted_at, originalDeletedAt);
      assert.strictEqual((await aliceAdapter.getCompletions(USER_ALICE, yesterdayDt)).length, 1);

      // 5. Nonexistent routine deletion returns false safely
      assert.strictEqual(await trackedAdapter.deleteRoutine(USER_ALICE, '99999999-9999-4999-8999-999999999999'), false);
    });

    test('Cross-user deletion is rejected without affecting target routine or completions and failed soft-delete never falls back to physical delete', async () => {
      const yesterdayDt = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
      const aliceRoutine = await aliceAdapter.addRoutine(USER_ALICE, { title: 'Alice Protected Routine' });
      await aliceAdapter.setRoutineStatus(USER_ALICE, { routineId: aliceRoutine.id, date: yesterdayDt, status: 'completed' });

      // Cross-user delete attempt by Bob must return false and leave Alice's routine active
      const bobAttempt = await bobAdapter.deleteRoutine(USER_BOB, aliceRoutine.id);
      assert.strictEqual(bobAttempt, false);
      const storedRow = db.tables.smart_routines.find(r => r.id === aliceRoutine.id);
      assert.strictEqual(storedRow.deleted_at || null, null);
      assert.strictEqual((await aliceAdapter.getCompletions(USER_ALICE, yesterdayDt)).length, 1);

      // Occurrence deletion keeps master routine active (deleted_at stays null)
      const tomorrowDt = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
      const occRes = await aliceAdapter.deleteRoutine(USER_ALICE, aliceRoutine.id, { scope: 'occurrence', date: tomorrowDt });
      assert.strictEqual(occRes.success, true);
      assert.strictEqual(db.tables.smart_routines.find(r => r.id === aliceRoutine.id).deleted_at || null, null);

      // Soft-delete update failure must throw and NEVER fall back to physical delete
      let physicalDeleteAttempted = false;
      const failingClient = db.createClient(USER_ALICE);
      const origFrom = failingClient.from.bind(failingClient);
      failingClient.from = (table) => {
        const qb = origFrom(table);
        const origDelete = qb.delete.bind(qb);
        qb.delete = () => {
          if (table === 'smart_routines') physicalDeleteAttempted = true;
          return origDelete();
        };
        qb.update = () => ({
          eq() { return this; },
          is() { return this; },
          select: async () => ({ data: null, error: { code: '42703', message: 'column "deleted_at" does not exist' } })
        });
        return qb;
      };

      const failingAdapter = new SupabaseSmartListAdapter(failingClient);
      await assert.rejects(
        () => failingAdapter.deleteRoutine(USER_ALICE, aliceRoutine.id),
        err => /deleted_at/i.test(err.message)
      );
      assert.strictEqual(physicalDeleteAttempted, false, 'Failed soft-delete must NEVER fall back to physical deletion');
      assert.ok(db.tables.smart_routines.find(r => r.id === aliceRoutine.id), 'Routine must still exist after failed soft-delete');
    });
  });
});
