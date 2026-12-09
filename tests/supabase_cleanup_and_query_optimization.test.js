const { describe, test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const DailyReportScheduler = require('../services/dailyReportScheduler');
const { SupabaseStorageAdapter } = require('../storage/taskStore');
const { SupabaseSmartListAdapter } = require('../storage/supabaseSmartListAdapter');

describe('Supabase Cleanup & Query Optimization Verification', () => {
  test('1. DailyReportScheduler batches multi-day completions into one range query and paginates >1000 discovery rows', async () => {
    let rangeQueries = 0;
    let perDayCompletionQueries = 0;
    const discoveryPages = [];

    const mockSupabase = {
      from(tableName) {
        if (['smart_routine_settings', 'smart_routines', 'todos'].includes(tableName)) {
          const state = { cols: '', isEq: false };
          const builder = {
            select(cols) {
              state.cols = cols;
              return builder;
            },
            eq() {
              state.isEq = true;
              return builder;
            },
            order() {
              return builder;
            },
            limit() {
              return builder;
            },
            range(from, to) {
              discoveryPages.push({ tableName, from, to });
              if (tableName === 'todos' && from === 0) {
                const page1 = Array.from({ length: 1000 }, (_, i) => ({ user_id: `u-page1-${i === 0 ? 'first' : 'shared'}` }));
                return Promise.resolve({ data: page1, error: null });
              }
              if (tableName === 'todos' && from === 1000) {
                return Promise.resolve({ data: [{ user_id: 'u-page2-user' }], error: null });
              }
              return Promise.resolve({ data: [], error: null });
            },
            then(resolve, reject) {
              if (tableName === 'smart_routine_settings' && state.isEq) {
                return Promise.resolve({
                  data: [{ user_id: 'u-page2-user', daily_summary_enabled: true, daily_summary_time: '22:00', timezone: 'UTC' }],
                  error: null
                }).then(resolve, reject);
              }
              if (tableName === 'smart_routines' && state.isEq) {
                return Promise.resolve({
                  data: [{ id: 'r1', user_id: 'u-page2-user', title: 'Read', order_index: 0, created_at: '2026-12-01T00:00:00Z' }],
                  error: null
                }).then(resolve, reject);
              }
              return Promise.resolve({ data: [], error: null }).then(resolve, reject);
            }
          };
          return builder;
        }

        if (tableName === 'smart_routine_completions') {
          let isRange = false;
          const builder = {
            select() { return builder; },
            eq() { return builder; },
            gte() { isRange = true; return builder; },
            lte() {
              isRange = true;
              rangeQueries++;
              return Promise.resolve({
                data: [{ routine_id: 'r1', date: '2026-12-05', status: 'completed', completed: true }],
                error: null
              });
            },
            then(resolve, reject) {
              if (!isRange) perDayCompletionQueries++;
              return Promise.resolve({ data: [], error: null }).then(resolve, reject);
            }
          };
          return builder;
        }

        if (tableName === 'smart_routine_reports') {
          const builder = {
            select() { return builder; },
            eq() { return builder; },
            order() { return Promise.resolve({ data: [], error: null }); },
            upsert() { return Promise.resolve({ error: null }); },
            delete() { return builder; },
            in() { return Promise.resolve({ error: null }); }
          };
          return builder;
        }

        return { select: () => Promise.resolve({ data: [], error: null }) };
      }
    };

    DailyReportScheduler.setTestClient(mockSupabase);
    try {
      const res = await DailyReportScheduler.processTick({
        now: new Date('2026-12-08T23:00:00Z'),
        userId: 'u-page2-user'
      });
      assert.strictEqual(res.success, true);
      assert.strictEqual(rangeQueries, 1, 'Multi-day missing reports must use one bounded range query instead of N per-day queries');
      assert.strictEqual(perDayCompletionQueries, 0, 'Must not fall back to N+1 per-day completion queries when .gte/.lte succeed');

      // Also verify paginated discovery when userId is omitted
      const discRes = await DailyReportScheduler.processTick({
        now: new Date('2026-12-08T01:00:00Z')
      });
      assert.strictEqual(discRes.success, true);
      assert.ok(discoveryPages.some(p => p.tableName === 'todos' && p.from === 1000 && p.to === 1999), 'Account discovery must paginate beyond 1000 rows');
      assert.ok(discRes.processedUsersCount >= 3, 'Discovered users must include page 2 users');
    } finally {
      DailyReportScheduler.setTestClient(null);
    }
  });

  test('2. SupabaseStorageAdapter.getAllTasks & getTombstones paginate cleanly past 1,000 rows', async () => {
    const taskPages = [];
    const tombstonePages = [];

    const mockClient = {
      from(table) {
        if (table === 'todos') {
          const builder = {
            select() { return builder; },
            eq() { return builder; },
            order() { return builder; },
            range(from, to) {
              taskPages.push([from, to]);
              if (from === 0) {
                return Promise.resolve({
                  data: Array.from({ length: 1000 }, (_, i) => ({
                    id: `t-${i}`,
                    user_id: 'u1',
                    title: `Task ${i}`,
                    completed: false,
                    created_at: '2026-12-01T00:00:00Z'
                  })),
                  error: null
                });
              }
              return Promise.resolve({
                data: [{
                  id: 't-1000',
                  user_id: 'u1',
                  title: 'Task 1000',
                  completed: false,
                  created_at: '2026-12-01T00:00:00Z'
                }],
                error: null
              });
            }
          };
          return builder;
        }
        if (table === 'todo_tombstones') {
          const builder = {
            upsert() { return Promise.resolve({ error: null }); },
            select() { return builder; },
            eq() { return builder; },
            range(from, to) {
              tombstonePages.push([from, to]);
              if (from === 0) {
                return Promise.resolve({
                  data: Array.from({ length: 1000 }, (_, i) => ({
                    todo_id: `del-${i}`,
                    user_id: 'u1',
                    deleted_at: '2026-12-01T00:00:00Z'
                  })),
                  error: null
                });
              }
              return Promise.resolve({
                data: [{ todo_id: 'del-1000', user_id: 'u1', deleted_at: '2026-12-01T00:00:00Z' }],
                error: null
              });
            }
          };
          return builder;
        }
      }
    };

    const adapter = new SupabaseStorageAdapter(mockClient);
    const tasks = await adapter.getAllTasks('u1');
    const tombstones = await adapter.getTombstones('u1');

    assert.strictEqual(tasks.length, 1001, 'getAllTasks must return all rows across multiple 1000-row pages');
    assert.deepStrictEqual(taskPages, [[0, 999], [1000, 1999]]);
    assert.strictEqual(tombstones.length, 1001, 'getTombstones must return all rows across multiple 1000-row pages');
    assert.deepStrictEqual(tombstonePages, [[0, 999], [1000, 1999]]);
  });

  test('3. SupabaseSmartListAdapter.getRoutines filters deleted_at IS NULL in SQL and falls back when column missing', async () => {
    const isFiltersApplied = [];
    const makeClient = (missingDeletedAt = false) => ({
      from(table) {
        if (table === 'smart_routine_completions') {
          const b = {
            select() { return b; },
            eq() { return b; },
            in() { return Promise.resolve({ data: [], error: null }); }
          };
          return b;
        }
        let usedIs = false;
        const b = {
          select() { return b; },
          eq() { return b; },
          is(col, val) {
            usedIs = true;
            isFiltersApplied.push([col, val]);
            return b;
          },
          order() { return b; },
          then(resolve, reject) {
            if (missingDeletedAt && usedIs) {
              return Promise.resolve({
                data: null,
                error: { code: '42703', message: 'column smart_routines.deleted_at does not exist' }
              }).then(resolve, reject);
            }
            return Promise.resolve({
              data: [
                { id: 'r1', user_id: 'u1', title: 'Active', order_index: 0, created_at: '2026-12-01T00:00:00Z', deleted_at: null }
              ],
              error: null
            }).then(resolve, reject);
          }
        };
        return b;
      }
    });

    const adapter = new SupabaseSmartListAdapter(makeClient(false));
    const active = await adapter.getRoutines('u1');
    assert.strictEqual(active.length, 1);
    assert.deepStrictEqual(isFiltersApplied[0], ['deleted_at', null]);

    const legacyAdapter = new SupabaseSmartListAdapter(makeClient(true));
    const fallbackRows = await legacyAdapter.getRoutines('u1');
    assert.strictEqual(fallbackRows.length, 1);
  });

  test('4. Read-only health check enforces strict SELECT-only safety without mutations or PII', () => {
    const healthSql = fs.readFileSync(path.join(ROOT, 'scripts', 'prod_supabase_health_check.sql'), 'utf8');
    const healthExecutableSql = healthSql.replace(/--.*$/gm, '');

    assert.doesNotMatch(healthExecutableSql, /\b(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|CREATE|GRANT|REVOKE)\b/i, 'Health check SQL must be strictly read-only');
    assert.match(healthSql, /pg_stat_user_indexes/);
    assert.match(healthSql, /pg_policies/);
    assert.match(healthSql, /pg_catalog\.pg_proc/);
    assert.match(healthSql, /storage\.buckets/);
    assert.doesNotMatch(healthExecutableSql, /\bemail\b/i, 'Health check SQL must not select or return user email PII');
  });
});
