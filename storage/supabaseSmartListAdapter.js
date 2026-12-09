/**
 * Production Supabase PostgreSQL Adapter for Smart Lists
 *
 * Implements the full authoritative SmartListStore interface backed by:
 *   - public.smart_routines
 *   - public.smart_routine_completions
 *   - public.smart_routine_reports
 *   - public.smart_routine_settings
 *
 * Security & Reliability Guarantees:
 *   1. Every operation validates a mandatory authenticated userId and scopes all
 *      SELECT/INSERT/UPDATE/DELETE calls with `.eq('user_id', validUserId)`, paired
 *      with per-request JWT Row-Level Security (RLS).
 *   2. Compatible with existing production schemas (Migrations 002–006) as well as
 *      optional forward-only Migration 010 columns (zero-downtime compatibility).
 *   3. Concurrent updates and duplicate submissions use PostgreSQL unique-constraint
 *      upserts (`onConflict: 'user_id,routine_id,date'`, `'user_id,date'`, `'user_id'`).
 *   4. Bounded query timeouts and normalized error status codes (400/403/404/409/503/504).
 */

const crypto = require('crypto');
const HabitStreakService = require('../services/habitStreakService');
const {
  validateStatusTransition,
  toYmdString,
  addDays,
  getLocalYmdInTimezone,
  getLocalTimeInTimezone
} = HabitStreakService;

const DEFAULT_TIMEOUT_MS = 8000;
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REMOVED_REASONS = new Set(['removed_from_tomorrow', 'created_for_future', 'tomorrow_only', 'one_day_assignment']);

function formatCompletion(c) {
  if (!c) return null;
  const reason = c.cancellationReason || c.cancellation_reason || null;
  const isRemoved = Boolean(
    c.removed ||
    c.status === 'removed' ||
    (c.status === 'cancelled' && REMOVED_REASONS.has(reason))
  );
  const status = isRemoved ? 'removed' : (c.status || (c.completed ? 'completed' : 'pending'));
  const routineId = c.routineId || c.routine_id || null;
  const userId = c.userId || c.user_id || null;
  return {
    id: c.id,
    userId,
    user_id: userId,
    routineId,
    routine_id: routineId,
    date: typeof c.date === 'string' ? c.date.slice(0, 10) : c.date,
    status,
    removed: isRemoved,
    completed: status === 'completed',
    titleOverride: c.titleOverride !== undefined ? c.titleOverride : (c.title_override !== undefined ? c.title_override : null),
    postponedTo: c.postponedTo || c.postponed_to || null,
    cancellationReason: reason,
    completedAt: c.completedAt || c.completed_at || null,
    carriedForward: Boolean(c.carriedForward || c.carried_forward),
    originalDate: c.originalDate || c.original_date || null,
    createdAt: c.createdAt || c.created_at || null,
    updatedAt: c.updatedAt || c.updated_at || null
  };
}

function normalizeTitleList(primary, fallbackA, fallbackB) {
  let list = primary;
  if (typeof list === 'string') {
    try { list = JSON.parse(list); } catch (_) { list = []; }
  }
  if (!Array.isArray(list)) {
    if (Array.isArray(fallbackA)) list = fallbackA;
    else if (Array.isArray(fallbackB)) list = fallbackB;
    else list = [];
  }
  return list
    .map(t => (typeof t === 'string' ? t.trim() : (t && t.title ? String(t.title).trim() : '')))
    .filter(Boolean);
}

function computeReportFields(userId, reportData, existingCreatedAt = null) {
  const date = toYmdString(reportData.date);

  const completedRoutines = normalizeTitleList(
    reportData.completedRoutines,
    reportData.completedList,
    reportData.completed_routines
  );
  const incompleteRoutines = normalizeTitleList(
    reportData.incompleteRoutines,
    reportData.incompleteList,
    reportData.incomplete_routines
  );
  const postponedRoutines = normalizeTitleList(
    reportData.postponedRoutines,
    reportData.postponed_routines,
    null
  );
  const cancelledRoutines = normalizeTitleList(
    reportData.cancelledRoutines,
    reportData.cancelled_routines,
    null
  );

  const completedCount = completedRoutines.length > 0
    ? completedRoutines.length
    : (typeof reportData.completedCount === 'number'
      ? reportData.completedCount
      : (typeof reportData.completed_count === 'number' ? reportData.completed_count : 0));
  const incompleteCount = incompleteRoutines.length > 0
    ? incompleteRoutines.length
    : (typeof reportData.incompleteCount === 'number'
      ? reportData.incompleteCount
      : (typeof reportData.incomplete_count === 'number' ? reportData.incomplete_count : 0));
  const postponedCount = postponedRoutines.length > 0
    ? postponedRoutines.length
    : (typeof reportData.postponedCount === 'number'
      ? reportData.postponedCount
      : (typeof reportData.postponed_count === 'number' ? reportData.postponed_count : 0));
  const cancelledCount = cancelledRoutines.length > 0
    ? cancelledRoutines.length
    : (typeof reportData.cancelledCount === 'number'
      ? reportData.cancelledCount
      : (typeof reportData.cancelled_count === 'number' ? reportData.cancelled_count : 0));

  const totalRoutines = typeof reportData.totalRoutines === 'number'
    ? reportData.totalRoutines
    : (typeof reportData.total_routines === 'number'
      ? reportData.total_routines
      : (completedCount + incompleteCount + cancelledCount));

  const eligibleCount = Math.max(0, totalRoutines - cancelledCount);
  const completionRate = typeof reportData.completionRate === 'number'
    ? reportData.completionRate
    : (typeof reportData.completion_rate === 'number'
      ? reportData.completion_rate
      : (eligibleCount > 0
        ? Math.round((completedCount / eligibleCount) * 100)
        : (totalRoutines > 0 ? Math.round((completedCount / totalRoutines) * 100) : 0)));

  const isStreakQualified = (eligibleCount > 0) && (completionRate >= 80);

  let status = 'Not Started';
  let statusBadge = totalRoutines === 0 ? 'No Routines' : 'Not Started';
  if (totalRoutines === 0) {
    status = 'Not Started';
    statusBadge = 'No Routines';
  } else if (eligibleCount > 0 && completedCount === eligibleCount) {
    status = 'Fully Completed';
    statusBadge = 'Exceptional';
  } else if (completionRate >= 80) {
    status = 'Partially Completed';
    statusBadge = 'Great Job';
  } else if (completionRate >= 50) {
    status = 'Partially Completed';
    statusBadge = 'Good Progress';
  } else if (completedCount > 0) {
    status = 'Partially Completed';
    statusBadge = 'Needs Focus';
  } else {
    status = 'Not Started';
    statusBadge = 'Not Started';
  }

  let closingStatement = reportData.closingStatement || reportData.closing_statement || null;
  if (!closingStatement) {
    if (totalRoutines === 0) {
      closingStatement = 'No routines scheduled for this date.';
    } else if (eligibleCount === 0 && cancelledCount > 0) {
      closingStatement = 'All scheduled routines were excused/cancelled for this date.';
    } else if (completedCount === eligibleCount) {
      closingStatement = 'Outstanding work! You completed 100% of your eligible routines today. All objectives achieved!';
    } else if (completionRate >= 80) {
      closingStatement = `Great job! You achieved ${completionRate}% routine completion today. Keep up the strong consistency tomorrow!`;
    } else if (completionRate >= 50) {
      closingStatement = `Good progress! You reached ${completionRate}% routine completion today. Stay focused to close out the remaining routines!`;
    } else if (completedCount > 0) {
      closingStatement = `Some routines completed today (${completionRate}%). Keep pushing forward tomorrow to build momentum!`;
    } else {
      closingStatement = 'No routines were completed today. Tomorrow is a fresh opportunity to start strong!';
    }
  }

  const rawSnapshot = Array.isArray(reportData.routinesSnapshot)
    ? reportData.routinesSnapshot
    : (Array.isArray(reportData.routines_snapshot) ? reportData.routines_snapshot : []);
  const routinesSnapshot = JSON.parse(JSON.stringify(rawSnapshot));

  const nowIso = new Date().toISOString();
  return {
    id: reportData.id || crypto.randomUUID(),
    userId,
    user_id: userId,
    date,
    totalRoutines,
    eligibleCount,
    completedCount,
    incompleteCount,
    postponedCount,
    cancelledCount,
    completionRate,
    isStreakQualified,
    status,
    statusBadge,
    closingStatement,
    completedRoutines,
    incompleteRoutines,
    postponedRoutines,
    cancelledRoutines,
    completedList: completedRoutines,
    incompleteList: incompleteRoutines,
    routinesSnapshot,
    carryForwardDecision: reportData.carryForwardDecision || reportData.carry_forward_decision || 'pending',
    createdAt: existingCreatedAt || reportData.createdAt || reportData.created_at || nowIso,
    updatedAt: nowIso,
    isReconciled: Boolean(reportData.isReconciled || reportData.is_reconciled)
  };
}

function normalizeDeletedReportDates(raw) {
  let list = raw;
  if (typeof list === 'string') {
    try { list = JSON.parse(list); } catch (_) { list = []; }
  }
  if (!Array.isArray(list)) return [];
  const unique = new Set();
  for (const item of list) {
    if (typeof item === 'string' && YMD_RE.test(item.trim())) {
      unique.add(item.trim());
    }
  }
  return Array.from(unique).sort();
}

function normalizeRoutineRecurrence(recurrence, hasEndDate) {
  if (recurrence === undefined || recurrence === null || String(recurrence).trim() === '') {
    return hasEndDate ? 'once' : 'daily';
  }
  const normalized = String(recurrence).trim().toLowerCase();
  if (normalized !== 'daily' && normalized !== 'once') {
    const err = new Error(`Invalid recurrence value "${recurrence}". Expected "daily" or "once".`);
    err.statusCode = 400;
    throw err;
  }
  return normalized;
}

function mapReportFromDb(row) {
  if (!row) return null;
  const userId = row.user_id || row.userId;
  const completedRoutines = normalizeTitleList(row.completed_routines, row.completedRoutines, row.completedList);
  const incompleteRoutines = normalizeTitleList(row.incomplete_routines, row.incompleteRoutines, row.incompleteList);
  const postponedRoutines = normalizeTitleList(row.postponed_routines, row.postponedRoutines, null);
  const cancelledRoutines = normalizeTitleList(row.cancelled_routines, row.cancelledRoutines, null);

  const totalRoutines = typeof row.total_routines === 'number' ? row.total_routines : (row.totalRoutines || 0);
  const cancelledCount = typeof row.cancelled_count === 'number' ? row.cancelled_count : cancelledRoutines.length;
  const eligibleCount = typeof row.eligible_count === 'number'
    ? row.eligible_count
    : Math.max(0, totalRoutines - cancelledCount);
  const completedCount = typeof row.completed_count === 'number' ? row.completed_count : completedRoutines.length;
  const incompleteCount = typeof row.incomplete_count === 'number' ? row.incomplete_count : incompleteRoutines.length;
  const postponedCount = typeof row.postponed_count === 'number' ? row.postponed_count : postponedRoutines.length;
  const completionRate = typeof row.completion_rate === 'number' ? row.completion_rate : (row.completionRate || 0);

  return {
    id: row.id,
    userId,
    user_id: userId,
    date: typeof row.date === 'string' ? row.date.slice(0, 10) : row.date,
    totalRoutines,
    eligibleCount,
    completedCount,
    incompleteCount,
    postponedCount,
    cancelledCount,
    completionRate,
    isStreakQualified: row.is_streak_qualified !== undefined
      ? Boolean(row.is_streak_qualified)
      : (eligibleCount > 0 && completionRate >= 80),
    status: row.status || 'Not Started',
    statusBadge: row.status_badge || row.statusBadge || (totalRoutines === 0 ? 'No Routines' : 'Not Started'),
    closingStatement: row.closing_statement || row.closingStatement || '',
    completedRoutines,
    incompleteRoutines,
    postponedRoutines,
    cancelledRoutines,
    completedList: completedRoutines,
    incompleteList: incompleteRoutines,
    routinesSnapshot: Array.isArray(row.routines_snapshot)
      ? row.routines_snapshot
      : (Array.isArray(row.routinesSnapshot)
          ? row.routinesSnapshot
          : (typeof row.routines_snapshot === 'string' ? (() => { try { const p = JSON.parse(row.routines_snapshot); return Array.isArray(p) ? p : []; } catch (_) { return []; } })() : [])),
    carryForwardDecision: row.carry_forward_decision || row.carryForwardDecision || 'pending',
    createdAt: row.created_at || row.createdAt || null,
    updatedAt: row.updated_at || row.updatedAt || null,
    isReconciled: Boolean(row.is_reconciled !== undefined ? row.is_reconciled : row.isReconciled)
  };
}

function mapSettingsFromDb(row) {
  if (!row) {
    return {
      dailySummaryEnabled: true,
      dailySummaryTime: '22:00',
      timezone: 'UTC',
      streakThreshold: 80,
      streakResetAt: null,
      deletedReportDates: [],
      updatedAt: null
    };
  }
  return {
    dailySummaryEnabled: row.daily_summary_enabled !== undefined
      ? Boolean(row.daily_summary_enabled)
      : (row.dailySummaryEnabled !== undefined ? Boolean(row.dailySummaryEnabled) : true),
    dailySummaryTime: row.daily_summary_time || row.dailySummaryTime || '22:00',
    timezone: row.timezone || 'UTC',
    streakThreshold: typeof row.streak_threshold === 'number'
      ? row.streak_threshold
      : (typeof row.streakThreshold === 'number' ? row.streakThreshold : 80),
    streakResetAt: row.streak_reset_at !== undefined
      ? row.streak_reset_at
      : (row.streakResetAt !== undefined ? row.streakResetAt : null),
    deletedReportDates: normalizeDeletedReportDates(row.deleted_report_dates !== undefined ? row.deleted_report_dates : row.deletedReportDates),
    updatedAt: row.updated_at || row.updatedAt || null
  };
}

function mapRoutineFromDb(row, markerCompletions = []) {
  if (!row) return null;
  const userId = row.user_id || row.userId;
  let startDate = row.start_date || row.startDate || null;
  let endDate = row.end_date !== undefined ? row.end_date : (row.endDate !== undefined ? row.endDate : null);
  let recurrence = row.recurrence || (endDate ? 'once' : 'daily');

  // Preserve exact client-side date-bound inference when DB lacks optional start_date/end_date columns
  if (!startDate && Array.isArray(markerCompletions) && markerCompletions.length > 0) {
    for (const c of markerCompletions) {
      if ((c.routine_id || c.routineId) !== row.id) continue;
      const reason = c.cancellation_reason || c.cancellationReason;
      const cDate = typeof c.date === 'string' ? c.date.slice(0, 10) : null;
      if (!cDate) continue;
      if (reason === 'tomorrow_only' || reason === 'one_day_assignment') {
        const nextDay = addDays(cDate, 1);
        startDate = nextDay;
        endDate = nextDay;
        recurrence = 'once';
        break;
      }
      if (reason === 'created_for_future') {
        const nextDay = addDays(cDate, 1);
        startDate = nextDay;
        endDate = null;
        recurrence = 'daily';
        break;
      }
    }
  }

  return {
    id: row.id,
    userId,
    user_id: userId,
    title: row.title,
    orderIndex: row.order_index !== undefined ? Number(row.order_index) : (Number(row.orderIndex) || 0),
    startDate: startDate ? toYmdString(startDate) : null,
    endDate: endDate ? toYmdString(endDate) : null,
    recurrence,
    createdAt: row.created_at || row.createdAt || null,
    updatedAt: row.updated_at || row.updatedAt || null,
    deletedAt: row.deleted_at || row.deletedAt || null
  };
}

const REPORT_SUMMARY_COLUMNS = [
  'id', 'user_id', 'date',
  'total_routines', 'eligible_count', 'completed_count', 'incomplete_count',
  'postponed_count', 'cancelled_count', 'completion_rate', 'is_streak_qualified',
  'status', 'status_badge', 'closing_statement',
  'completed_routines', 'incomplete_routines', 'postponed_routines', 'cancelled_routines',
  'is_reconciled', 'carry_forward_decision', 'created_at', 'updated_at'
].join(',');

class SupabaseSmartListAdapter {
  constructor(supabaseClient, options = {}) {
    if (!supabaseClient || typeof supabaseClient.from !== 'function') {
      throw new Error('[SupabaseSmartListAdapter] Valid Supabase client instance is required');
    }
    this.client = supabaseClient;
    this.timeoutMs = typeof options.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_TIMEOUT_MS;
    this.tables = {
      routines: options.routinesTable || 'smart_routines',
      completions: options.completionsTable || 'smart_routine_completions',
      reports: options.reportsTable || 'smart_routine_reports',
      settings: options.settingsTable || 'smart_routine_settings'
    };
    this._settingsQueue = new Map();
    this._inFlightReconcile = new Map();
  }

  _withSettingsLock(userId, fn) {
    const prev = this._settingsQueue.get(userId) || Promise.resolve();
    const next = prev.then(fn, fn);
    const cleanup = next.finally(() => {
      if (this._settingsQueue.get(userId) === cleanup) {
        this._settingsQueue.delete(userId);
      }
    });
    this._settingsQueue.set(userId, cleanup);
    return next;
  }

  _validateUserId(userId, opName) {
    if (typeof userId !== 'string' || !userId.trim()) {
      const err = new Error(`[SupabaseSmartListAdapter] Authenticated userId is required for ${opName}`);
      err.statusCode = 401;
      throw err;
    }
    return userId.trim();
  }

  _classifyError(err, opName) {
    if (!err) return null;
    if (err.statusCode) return err;

    const code = String(err.code || '');
    const name = String(err.name || '');
    const msg = String(err.message || err);

    if (name === 'AbortError' || name === 'TimeoutError' || code === 'SUPABASE_TIMEOUT' || /timed?\s*out/i.test(msg)) {
      const out = new Error(`Smart Lists database request timed out during ${opName}`);
      out.statusCode = 504;
      out.code = 'SUPABASE_TIMEOUT';
      out.cause = err;
      return out;
    }

    if (
      code === 'ECONNREFUSED' ||
      code === 'ENOTFOUND' ||
      code === 'ECONNRESET' ||
      code === 'ETIMEDOUT' ||
      /fetch failed|network\s*error|socket hang up/i.test(msg)
    ) {
      const out = new Error(`Smart Lists database unavailable during ${opName}`);
      out.statusCode = 503;
      out.code = 'SUPABASE_NETWORK_ERROR';
      out.cause = err;
      return out;
    }

    if (code === '23505') {
      const out = new Error(`Duplicate Smart Lists record conflict during ${opName}`);
      out.statusCode = 409;
      out.code = code;
      out.cause = err;
      return out;
    }

    if (code === '42501' || /row-level security|permission denied/i.test(msg)) {
      const out = new Error(`Access denied for Smart Lists operation: ${opName}`);
      out.statusCode = 403;
      out.code = '42501';
      out.cause = err;
      return out;
    }

    if (code === '22P02' || code === '23514' || code === '22001' || code === '22023') {
      const out = new Error(`Invalid input for Smart Lists operation ${opName}: ${msg}`);
      out.statusCode = 400;
      out.code = code;
      out.cause = err;
      return out;
    }

    const out = new Error(`Supabase Smart Lists error during ${opName}: ${msg}`);
    out.statusCode = 500;
    out.code = code || 'SUPABASE_ERROR';
    out.cause = err;
    return out;
  }

  _isMissingColumnError(err) {
    const code = String(err?.code || err?.cause?.code || '');
    const msg = String(err?.message || err?.cause?.message || '');
    return code === '42703' || code === 'PGRST204' || /could not find the '.*' column|column .* does not exist/i.test(msg);
  }

  async _mutateWithOptionalColumns(buildQuery, payload, optionalCols, opName) {
    try {
      const data = await this._exec(buildQuery(payload), opName);
      return { data, usedSchemaFallback: false };
    } catch (err) {
      if (!this._isMissingColumnError(err) || !Array.isArray(optionalCols) || optionalCols.length === 0) {
        throw err;
      }
      const stripCols = (item) => {
        const copy = { ...item };
        for (const col of optionalCols) {
          delete copy[col];
        }
        return copy;
      };
      const fallbackPayload = Array.isArray(payload) ? payload.map(stripCols) : stripCols(payload);
      const data = await this._exec(buildQuery(fallbackPayload), `${opName}.schemaFallback`);
      return { data, usedSchemaFallback: true };
    }
  }

  async _upsertOptionalColumns(tableName, payload, upsertOptions, optionalCols, singleMode, opName) {
    const buildQuery = (rowPayload) => {
      let q = this.client.from(tableName).upsert(rowPayload, upsertOptions);
      if (singleMode === 'single') q = q.select('*').single();
      else if (singleMode === 'maybeSingle') q = q.select('*').maybeSingle();
      return q;
    };
    const { data } = await this._mutateWithOptionalColumns(buildQuery, payload, optionalCols, opName);
    return data;
  }

  async _exec(queryOrPromise, opName) {
    let timer = null;
    try {
      const timeoutPromise = new Promise((_, reject) => {
        timer = setTimeout(() => {
          const timeoutErr = new Error(`Timed out after ${this.timeoutMs}ms`);
          timeoutErr.name = 'TimeoutError';
          timeoutErr.code = 'SUPABASE_TIMEOUT';
          reject(timeoutErr);
        }, this.timeoutMs);
        if (typeof timer.unref === 'function') timer.unref();
      });

      const result = await Promise.race([Promise.resolve(queryOrPromise), timeoutPromise]);
      if (result && result.error) {
        throw this._classifyError(result.error, opName);
      }
      return result ? result.data : null;
    } catch (err) {
      throw this._classifyError(err, opName);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async _fetchMarkerCompletions(validUserId) {
    try {
      const rows = await this._exec(
        this.client
          .from(this.tables.completions)
          .select('routine_id, date, status, cancellation_reason')
          .eq('user_id', validUserId)
          .in('cancellation_reason', ['tomorrow_only', 'one_day_assignment', 'created_for_future']),
        'fetchMarkerCompletions'
      );
      return Array.isArray(rows) ? rows : [];
    } catch (err) {
      // If a simplified mock doesn't support `.in()`, fall back gracefully without hiding real network/timeout errors
      if (err.statusCode === 503 || err.statusCode === 504 || err.statusCode === 403) {
        throw err;
      }
      return [];
    }
  }

  // --- Routines CRUD ---

  async getRoutines(userId, date = null) {
    const validUserId = this._validateUserId(userId, 'getRoutines');
    const cleanDate = date ? toYmdString(date) : null;

    const fetchActiveRoutines = async () => {
      const baseQuery = this.client
        .from(this.tables.routines)
        .select('*')
        .eq('user_id', validUserId);
      const supportsIsFilter = Boolean(baseQuery && typeof baseQuery.is === 'function');
      if (supportsIsFilter) {
        try {
          return await this._exec(
            baseQuery
              .is('deleted_at', null)
              .order('order_index', { ascending: true })
              .order('created_at', { ascending: true }),
            'getRoutines'
          );
        } catch (err) {
          if (!this._isMissingColumnError(err)) throw err;
        }
      }
      return this._exec(
        this.client
          .from(this.tables.routines)
          .select('*')
          .eq('user_id', validUserId)
          .order('order_index', { ascending: true })
          .order('created_at', { ascending: true }),
        'getRoutinesFallback'
      );
    };

    const [rows, markers] = await Promise.all([
      fetchActiveRoutines(),
      this._fetchMarkerCompletions(validUserId)
    ]);

    return (Array.isArray(rows) ? rows : [])
      .map(row => mapRoutineFromDb(row, markers))
      .filter(r => {
        if (!r || r.deletedAt) return false;
        if (r.userId !== validUserId) return false;
        if (cleanDate) {
          if (r.startDate && cleanDate < toYmdString(r.startDate)) return false;
          if (r.endDate && cleanDate > toYmdString(r.endDate)) return false;
        }
        return true;
      })
      .sort((a, b) => (a.orderIndex || 0) - (b.orderIndex || 0) || new Date(a.createdAt || 0) - new Date(b.createdAt || 0));
  }

  async addRoutine(userId, { title, orderIndex = 0, startDate = null, endDate = null, recurrence = 'daily', createdAt = null } = {}) {
    const validUserId = this._validateUserId(userId, 'addRoutine');
    if (typeof title !== 'string' || !title.trim()) {
      const err = new Error('Routine title is required');
      err.statusCode = 400;
      throw err;
    }
    const trimmed = title.trim();
    if (trimmed.length > 150) {
      const err = new Error('Routine title must not exceed 150 characters');
      err.statusCode = 400;
      throw err;
    }
    const numericOrder = Number(orderIndex) || 0;
    if (!Number.isFinite(numericOrder) || numericOrder < 0) {
      const err = new Error('orderIndex must be a non-negative number');
      err.statusCode = 400;
      throw err;
    }

    // Prevent case-insensitive duplicate routine titles for the same user
    const existing = await this.getRoutines(validUserId);
    if (existing.some(r => r.title.toLowerCase() === trimmed.toLowerCase())) {
      const err = new Error('A routine with this name already exists');
      err.statusCode = 409;
      throw err;
    }

    const cleanStart = startDate ? toYmdString(startDate) : null;
    const cleanEnd = endDate ? toYmdString(endDate) : null;
    if (cleanStart && cleanEnd && cleanEnd < cleanStart) {
      const err = new Error('Invalid date range: endDate cannot be earlier than startDate');
      err.statusCode = 400;
      throw err;
    }
    const cleanRecurrence = normalizeRoutineRecurrence(recurrence, Boolean(cleanEnd));
    const createdIso = createdAt ? new Date(createdAt).toISOString() : new Date().toISOString();
    const id = crypto.randomUUID();

    const insertPayload = {
      id,
      user_id: validUserId,
      title: trimmed,
      order_index: numericOrder,
      start_date: cleanStart,
      end_date: cleanEnd,
      recurrence: cleanRecurrence,
      created_at: createdIso
    };

    const { data: inserted, usedSchemaFallback } = await this._mutateWithOptionalColumns(
      (rowPayload) => this.client
        .from(this.tables.routines)
        .insert(rowPayload)
        .select('*')
        .single(),
      insertPayload,
      ['start_date', 'end_date', 'recurrence'],
      'addRoutine'
    );

    const todayStr = toYmdString(new Date());
    if (cleanStart && cleanStart > todayStr) {
      const isOneDay = Boolean(cleanEnd && cleanEnd === cleanStart) || cleanRecurrence === 'once';
      await this._exec(
        this.client
          .from(this.tables.completions)
          .upsert({
            id: crypto.randomUUID(),
            user_id: validUserId,
            routine_id: inserted.id,
            date: todayStr,
            status: 'cancelled',
            completed: false,
            cancellation_reason: isOneDay ? 'tomorrow_only' : 'created_for_future',
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString()
          }, { onConflict: 'user_id,routine_id,date' }),
        'addRoutineFutureMarker'
      );
    }

    const mapped = mapRoutineFromDb(inserted);
    if (usedSchemaFallback) {
      if (cleanStart) mapped.startDate = cleanStart;
      if (cleanEnd) mapped.endDate = cleanEnd;
      mapped.recurrence = cleanRecurrence;
    }
    return mapped;
  }

  async updateRoutine(userId, routineId, updates = {}) {
    const validUserId = this._validateUserId(userId, 'updateRoutine');
    if (!routineId || typeof routineId !== 'string') {
      return null;
    }

    const patch = { updated_at: new Date().toISOString() };
    const optionalCols = [];
    if (updates.title !== undefined) {
      if (typeof updates.title !== 'string' || !updates.title.trim()) {
        const err = new Error('Routine title cannot be empty');
        err.statusCode = 400;
        throw err;
      }
      const trimmed = updates.title.trim();
      if (trimmed.length > 150) {
        const err = new Error('Routine title must not exceed 150 characters');
        err.statusCode = 400;
        throw err;
      }
      const existing = await this.getRoutines(validUserId);
      if (existing.some(r => r.id !== routineId && r.title.toLowerCase() === trimmed.toLowerCase())) {
        const err = new Error('A routine with this name already exists');
        err.statusCode = 409;
        throw err;
      }
      patch.title = trimmed;
    }

    if (typeof updates.orderIndex === 'number') {
      if (!Number.isInteger(updates.orderIndex) || updates.orderIndex < 0) {
        const err = new Error('orderIndex must be a non-negative integer');
        err.statusCode = 400;
        throw err;
      }
      patch.order_index = updates.orderIndex;
    }

    if (updates.startDate !== undefined || updates.start_date !== undefined) {
      const rawStart = updates.startDate !== undefined ? updates.startDate : updates.start_date;
      patch.start_date = rawStart ? toYmdString(rawStart) : null;
      optionalCols.push('start_date');
    }
    if (updates.endDate !== undefined || updates.end_date !== undefined) {
      const rawEnd = updates.endDate !== undefined ? updates.endDate : updates.end_date;
      patch.end_date = rawEnd ? toYmdString(rawEnd) : null;
      optionalCols.push('end_date');
    }
    if (patch.start_date && patch.end_date && patch.end_date < patch.start_date) {
      const err = new Error('Invalid date range: endDate cannot be earlier than startDate');
      err.statusCode = 400;
      throw err;
    }
    if (updates.recurrence !== undefined) {
      patch.recurrence = normalizeRoutineRecurrence(updates.recurrence, Boolean(patch.end_date));
      optionalCols.push('recurrence');
    }
    if (updates.deletedAt !== undefined || updates.deleted_at !== undefined) {
      patch.deleted_at = updates.deletedAt !== undefined ? updates.deletedAt : updates.deleted_at;
      optionalCols.push('deleted_at');
    }

    let updated;
    try {
      const res = await this._mutateWithOptionalColumns(
        (rowPayload) => this.client
          .from(this.tables.routines)
          .update(rowPayload)
          .eq('id', routineId)
          .eq('user_id', validUserId)
          .select('*')
          .maybeSingle(),
        patch,
        optionalCols,
        'updateRoutine'
      );
      updated = res.data;
    } catch (err) {
      if (err.code === '22P02') return null;
      throw err;
    }

    return updated ? mapRoutineFromDb(updated) : null;
  }

  async deleteRoutine(userId, routineId, options = {}) {
    const validUserId = this._validateUserId(userId, 'deleteRoutine');
    if (!routineId || typeof routineId !== 'string') return false;

    let scope = 'entire';
    let date = null;
    if (typeof options === 'string') {
      scope = options;
    } else if (typeof options === 'object' && options !== null) {
      scope = options.scope || (options.date ? 'occurrence' : 'entire');
      date = options.date ? toYmdString(options.date) : null;
    }

    if (scope === 'occurrence' && date) {
      return await this.removeOccurrenceFromDate(validUserId, { routineId, date });
    }

    let existingRoutine;
    try {
      existingRoutine = await this._exec(
        this.client
          .from(this.tables.routines)
          .select('id, deleted_at')
          .eq('id', routineId)
          .eq('user_id', validUserId)
          .maybeSingle(),
        'deleteRoutine.find'
      );
    } catch (err) {
      if (err.code === '22P02') return false;
      throw err;
    }

    // Nonexistent, cross-user, or already soft-deleted routines are handled idempotently
    if (!existingRoutine || existingRoutine.deleted_at || existingRoutine.deletedAt) {
      return false;
    }

    const nowIso = new Date().toISOString();
    let updatedRows;
    try {
      let query = this.client
        .from(this.tables.routines)
        .update({
          deleted_at: nowIso,
          updated_at: nowIso
        })
        .eq('id', routineId)
        .eq('user_id', validUserId);

      if (typeof query.is === 'function') {
        query = query.is('deleted_at', null);
      }

      updatedRows = await this._exec(
        query.select('id, deleted_at'),
        'deleteRoutine'
      );
    } catch (err) {
      if (err.code === '22P02') return false;
      throw err;
    }

    if (!Array.isArray(updatedRows) || updatedRows.length === 0) {
      return false;
    }

    // Soft deletion does not trigger ON DELETE CASCADE: clean up only today/future
    // completion rows while preserving all historical completions (< todayStr) for
    // streak and report history integrity.
    const todayStr = toYmdString(new Date());
    try {
      await this._exec(
        this.client
          .from(this.tables.completions)
          .delete()
          .eq('user_id', validUserId)
          .eq('routine_id', routineId)
          .gte('date', todayStr),
        'deleteRoutineFutureCompletions'
      );
    } catch (cleanupErr) {
      console.warn('[SupabaseSmartListAdapter] Non-fatal future completion cleanup notice:', cleanupErr.message);
    }

    return true;
  }

  // --- Completions & 4-State Routine Operations ---

  async getCompletions(userId, date) {
    const validUserId = this._validateUserId(userId, 'getCompletions');
    const cleanDate = date ? toYmdString(date) : null;

    let query = this.client
      .from(this.tables.completions)
      .select('*')
      .eq('user_id', validUserId);

    if (cleanDate) {
      query = query.eq('date', cleanDate);
    }

    const rows = await this._exec(query, 'getCompletions');
    return (Array.isArray(rows) ? rows : []).map(formatCompletion);
  }

  async getAllCompletions(userId) {
    const validUserId = this._validateUserId(userId, 'getAllCompletions');
    const rows = await this._exec(
      this.client
        .from(this.tables.completions)
        .select('*')
        .eq('user_id', validUserId),
      'getAllCompletions'
    );
    return (Array.isArray(rows) ? rows : []).map(formatCompletion);
  }

  async getRoutineOccurrences(userId, routineId) {
    const validUserId = this._validateUserId(userId, 'getRoutineOccurrences');
    if (!routineId) return [];
    let rows;
    try {
      rows = await this._exec(
        this.client
          .from(this.tables.completions)
          .select('*')
          .eq('user_id', validUserId)
          .eq('routine_id', routineId)
          .order('date', { ascending: true }),
        'getRoutineOccurrences'
      );
    } catch (err) {
      if (err.code === '22P02') return [];
      throw err;
    }
    return (Array.isArray(rows) ? rows : [])
      .map(formatCompletion)
      .sort((a, b) => (a.date || '').localeCompare(b.date || ''));
  }

  async _requireOwnedRoutine(validUserId, routineId, opName) {
    let routineRow;
    try {
      routineRow = await this._exec(
        this.client
          .from(this.tables.routines)
          .select('*')
          .eq('id', routineId)
          .eq('user_id', validUserId)
          .maybeSingle(),
        opName
      );
    } catch (err) {
      if (err.code === '22P02') routineRow = null;
      else throw err;
    }

    if (!routineRow || routineRow.deleted_at || routineRow.deletedAt) {
      const err = new Error('Routine not found or access denied');
      err.statusCode = 404;
      throw err;
    }
    return mapRoutineFromDb(routineRow);
  }

  async setRoutineStatus(userId, { routineId, date, status, postponedTo = null, cancellationReason = null, completedAt = null, updatedAt = null } = {}) {
    const validUserId = this._validateUserId(userId, 'setRoutineStatus');
    const cleanDate = toYmdString(date);

    // 1. Verify routine ownership & fetch existing completion concurrently
    const [routine, existingRow] = await Promise.all([
      this._requireOwnedRoutine(validUserId, routineId, 'setRoutineStatus.verifyRoutine'),
      this._exec(
        this.client
          .from(this.tables.completions)
          .select('*')
          .eq('user_id', validUserId)
          .eq('routine_id', routineId)
          .eq('date', cleanDate)
          .maybeSingle(),
        'setRoutineStatus.fetchExisting'
      ).catch(err => (err.code === '22P02' ? null : Promise.reject(err)))
    ]);

    const currentStatus = existingRow
      ? (existingRow.status || (existingRow.completed ? 'completed' : 'pending'))
      : 'pending';

    const validation = validateStatusTransition(currentStatus, status, {
      date: cleanDate,
      postponedTo,
      cancellationReason
    });

    const normalizedStatus = validation.normalizedStatus;
    const cleanPostponedTo = validation.postponedTo;
    const cleanReason = validation.cancellationReason;
    const nowIso = updatedAt || new Date().toISOString();
    const resolvedCompletedAt = normalizedStatus === 'completed' ? (completedAt || nowIso) : null;

    const upsertPayload = {
      id: (existingRow && existingRow.id) || crypto.randomUUID(),
      user_id: validUserId,
      routine_id: routine.id,
      date: cleanDate,
      status: normalizedStatus,
      completed: normalizedStatus === 'completed',
      completed_at: resolvedCompletedAt,
      postponed_to: cleanPostponedTo,
      cancellation_reason: cleanReason,
      carried_forward: existingRow ? Boolean(existingRow.carried_forward) : false,
      original_date: existingRow ? (existingRow.original_date || null) : null,
      title_override: existingRow && existingRow.title_override !== undefined ? existingRow.title_override : null,
      created_at: (existingRow && existingRow.created_at) || nowIso,
      updated_at: nowIso
    };

    const savedRow = await this._exec(
      this.client
        .from(this.tables.completions)
        .upsert(upsertPayload, { onConflict: 'user_id,routine_id,date' })
        .select('*')
        .single(),
      'setRoutineStatus.upsert'
    );

    let targetOccurrence = null;
    if (normalizedStatus === 'postponed' && cleanPostponedTo) {
      const existingTarget = await this._exec(
        this.client
          .from(this.tables.completions)
          .select('*')
          .eq('user_id', validUserId)
          .eq('routine_id', routine.id)
          .eq('date', cleanPostponedTo)
          .maybeSingle(),
        'setRoutineStatus.fetchTarget'
      );

      const targetPayload = existingTarget
        ? {
            ...existingTarget,
            user_id: validUserId,
            routine_id: routine.id,
            date: cleanPostponedTo,
            carried_forward: true,
            original_date: existingTarget.original_date || cleanDate,
            updated_at: new Date().toISOString()
          }
        : {
            id: crypto.randomUUID(),
            user_id: validUserId,
            routine_id: routine.id,
            date: cleanPostponedTo,
            status: 'pending',
            completed: false,
            completed_at: null,
            postponed_to: null,
            cancellation_reason: null,
            carried_forward: true,
            original_date: cleanDate,
            title_override: upsertPayload.title_override || null,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString()
          };

      targetOccurrence = await this._exec(
        this.client
          .from(this.tables.completions)
          .upsert(targetPayload, { onConflict: 'user_id,routine_id,date' })
          .select('*')
          .single(),
        'setRoutineStatus.upsertTarget'
      );
    }

    return {
      record: formatCompletion(savedRow),
      targetRecord: targetOccurrence ? formatCompletion(targetOccurrence) : null
    };
  }

  async postponeRoutine(userId, routineId, date, postponedTo) {
    return await this.setRoutineStatus(userId, {
      routineId,
      date,
      status: 'postponed',
      postponedTo
    });
  }

  async cancelRoutine(userId, routineId, date, cancellationReason = null) {
    const res = await this.setRoutineStatus(userId, {
      routineId,
      date,
      status: 'cancelled',
      cancellationReason
    });
    return res.record;
  }

  async undoCancelRoutine(userId, routineId, date) {
    const validUserId = this._validateUserId(userId, 'undoCancelRoutine');
    const cleanDate = toYmdString(date);

    let existing;
    try {
      existing = await this._exec(
        this.client
          .from(this.tables.completions)
          .select('*')
          .eq('user_id', validUserId)
          .eq('routine_id', routineId)
          .eq('date', cleanDate)
          .maybeSingle(),
        'undoCancelRoutine.fetch'
      );
    } catch (err) {
      if (err.code === '22P02') existing = null;
      else throw err;
    }

    if (!existing) {
      const err = new Error('Routine completion record not found');
      err.statusCode = 404;
      throw err;
    }

    const updated = await this._exec(
      this.client
        .from(this.tables.completions)
        .update({
          status: 'pending',
          completed: false,
          completed_at: null,
          cancellation_reason: null,
          updated_at: new Date().toISOString()
        })
        .eq('id', existing.id)
        .eq('user_id', validUserId)
        .select('*')
        .single(),
      'undoCancelRoutine.update'
    );

    const formatted = formatCompletion(updated);
    return Object.assign({ success: true, record: formatted }, formatted);
  }

  // --- Carry-Forward Operation ---

  async carryForward(userId, { date, decision } = {}) {
    const validUserId = this._validateUserId(userId, 'carryForward');
    const cleanDate = toYmdString(date);
    const nextDayStr = addDays(cleanDate, 1);

    if (!['yes', 'no'].includes(decision)) {
      const err = new Error('Decision must be either "yes" or "no"');
      err.statusCode = 400;
      throw err;
    }

    const [userRoutines, todayComps, nextDayComps] = await Promise.all([
      this.getRoutines(validUserId, cleanDate),
      this.getCompletions(validUserId, cleanDate),
      this.getCompletions(validUserId, nextDayStr)
    ]);

    const todayCompMap = new Map(todayComps.map(c => [c.routineId, c]));
    const nextCompMap = new Map(nextDayComps.map(c => [c.routineId, c]));

    const carriedRoutines = [];
    const postponedTitles = [];
    const upsertRows = [];
    const nowIso = new Date().toISOString();

    if (decision === 'yes') {
      for (const routine of userRoutines) {
        const comp = todayCompMap.get(routine.id);
        const status = comp ? comp.status : 'pending';
        if (status !== 'completed' && status !== 'cancelled' && status !== 'removed') {
          upsertRows.push({
            id: (comp && comp.id) || crypto.randomUUID(),
            user_id: validUserId,
            routine_id: routine.id,
            date: cleanDate,
            status: 'postponed',
            completed: false,
            completed_at: null,
            postponed_to: nextDayStr,
            cancellation_reason: null,
            carried_forward: comp ? Boolean(comp.carriedForward) : false,
            original_date: comp ? (comp.originalDate || null) : null,
            title_override: comp ? (comp.titleOverride || null) : null,
            created_at: (comp && comp.createdAt) || nowIso,
            updated_at: nowIso
          });

          postponedTitles.push(routine.title);

          const nextComp = nextCompMap.get(routine.id);
          if (!nextComp || nextComp.status !== 'completed') {
            upsertRows.push({
              id: (nextComp && nextComp.id) || crypto.randomUUID(),
              user_id: validUserId,
              routine_id: routine.id,
              date: nextDayStr,
              status: 'pending',
              completed: false,
              completed_at: null,
              postponed_to: null,
              cancellation_reason: null,
              carried_forward: true,
              original_date: cleanDate,
              title_override: (nextComp && nextComp.titleOverride) || (comp && comp.titleOverride) || null,
              created_at: (nextComp && nextComp.createdAt) || nowIso,
              updated_at: nowIso
            });
          }

          carriedRoutines.push({
            routineId: routine.id,
            title: routine.title,
            nextDate: nextDayStr
          });
        }
      }

      if (upsertRows.length > 0) {
        await this._exec(
          this.client
            .from(this.tables.completions)
            .upsert(upsertRows, { onConflict: 'user_id,routine_id,date' }),
          'carryForward.upsertCompletions'
        );
      }
    }

    const refreshedTodayCompletions = await this.getCompletions(validUserId, cleanDate);
    const dayStats = HabitStreakService.calculateDayStatistics({
      routines: userRoutines,
      completions: refreshedTodayCompletions,
      date: cleanDate
    });

    const completedTitles = dayStats.routines.filter(r => r.isCompleted).map(r => r.title);
    const incompleteTitles = dayStats.routines.filter(r => r.isPending).map(r => r.title);
    const cancelledTitles = dayStats.routines.filter(r => r.isCancelled).map(r => r.title);

    let closingStatement = '';
    if (decision === 'yes') {
      closingStatement = carriedRoutines.length > 0
        ? `${carriedRoutines.length} incomplete routine${carriedRoutines.length === 1 ? '' : 's'} were carried forward to tomorrow (${nextDayStr}).`
        : 'All routines were already completed or excused; no routines carried forward.';
    } else {
      closingStatement = "Today's checklist was closed without carrying forward routines.";
    }

    const report = await this.saveReport(validUserId, {
      date: cleanDate,
      totalRoutines: dayStats.totalCount,
      eligibleCount: dayStats.eligibleCount,
      completedCount: dayStats.completedCount,
      incompleteCount: dayStats.pendingCount,
      postponedCount: dayStats.postponedCount,
      cancelledCount: dayStats.cancelledCount,
      completionRate: dayStats.completionRate,
      completedRoutines: completedTitles,
      incompleteRoutines: incompleteTitles,
      postponedRoutines: postponedTitles,
      cancelledRoutines: cancelledTitles,
      closingStatement,
      carryForwardDecision: decision
    }, { overwrite: true });

    return {
      success: true,
      date: cleanDate,
      nextDayStr,
      nextDay: nextDayStr,
      decision,
      carriedCount: carriedRoutines.length,
      carriedRoutines,
      postponedRoutines: postponedTitles,
      report
    };
  }

  // --- Next-Day Routines Management ---

  async getNextDayRoutines(userId, { date } = {}) {
    const validUserId = this._validateUserId(userId, 'getNextDayRoutines');
    const cleanDate = date ? toYmdString(date) : addDays(toYmdString(new Date()), 1);

    const [allUserRoutines, dayCompletions] = await Promise.all([
      this.getRoutines(validUserId),
      this.getCompletions(validUserId, cleanDate)
    ]);

    const compMap = new Map(dayCompletions.map(c => [c.routineId, c]));
    const result = [];

    for (const routine of allUserRoutines) {
      if (routine.deletedAt) continue;
      const comp = compMap.get(routine.id);
      const isCarried = Boolean(comp && comp.carriedForward);
      const hasExplicitAssignment = Boolean(comp && comp.status !== 'removed' && !comp.removed);
      if (routine.startDate && cleanDate < toYmdString(routine.startDate) && !hasExplicitAssignment) continue;
      if (routine.endDate && cleanDate > toYmdString(routine.endDate) && !isCarried && !hasExplicitAssignment) continue;

      if (comp && (comp.status === 'removed' || comp.removed === true)) {
        continue;
      }

      const status = comp ? comp.status : 'pending';
      const displayTitle = (comp && comp.titleOverride) || routine.title;

      result.push({
        routineId: routine.id,
        title: displayTitle,
        orderIndex: routine.orderIndex || 0,
        date: cleanDate,
        status,
        completed: status === 'completed',
        carriedForward: isCarried,
        originalDate: comp ? (comp.originalDate || null) : null,
        source: isCarried ? 'carried_forward' : 'scheduled'
      });
    }

    return {
      date: cleanDate,
      totalCount: result.length,
      routines: result
    };
  }

  async assignRoutineToDate(userId, { routineId, date, title, isOneDay = true } = {}) {
    const validUserId = this._validateUserId(userId, 'assignRoutineToDate');
    const cleanDate = toYmdString(date || addDays(toYmdString(new Date()), 1));
    const todayStr = toYmdString(new Date());

    let routine = null;
    let targetRoutineId = routineId || null;

    if (targetRoutineId) {
      try {
        const row = await this._exec(
          this.client
            .from(this.tables.routines)
            .select('*')
            .eq('id', targetRoutineId)
            .eq('user_id', validUserId)
            .maybeSingle(),
          'assignRoutineToDate.findRoutine'
        );
        if (row && !row.deleted_at && !row.deletedAt) routine = mapRoutineFromDb(row);
      } catch (err) {
        if (err.code !== '22P02') throw err;
      }
    }

    if (!routine && title && typeof title === 'string' && title.trim()) {
      const trimmedTitle = title.trim();
      if (trimmedTitle.length > 150) {
        const err = new Error('Routine title must not exceed 150 characters');
        err.statusCode = 400;
        throw err;
      }

      const existingNextDay = await this.getNextDayRoutines(validUserId, { date: cleanDate });
      if (existingNextDay.routines.some(r => r.title.toLowerCase() === trimmedTitle.toLowerCase())) {
        const err = new Error('A routine with this name already exists for tomorrow');
        err.statusCode = 409;
        throw err;
      }

      const existingRoutines = await this.getRoutines(validUserId);
      const createdId = crypto.randomUUID();
      const inserted = await this._exec(
        this.client
          .from(this.tables.routines)
          .insert({
            id: createdId,
            user_id: validUserId,
            title: trimmedTitle,
            order_index: existingRoutines.length,
            created_at: new Date().toISOString()
          })
          .select('*')
          .single(),
        'assignRoutineToDate.createRoutine'
      );

      routine = mapRoutineFromDb(inserted);
      routine.startDate = cleanDate;
      routine.endDate = isOneDay ? cleanDate : null;
      routine.recurrence = isOneDay ? 'once' : 'daily';
      targetRoutineId = routine.id;

      if (cleanDate > todayStr) {
        await this._exec(
          this.client
            .from(this.tables.completions)
            .upsert({
              id: crypto.randomUUID(),
              user_id: validUserId,
              routine_id: targetRoutineId,
              date: todayStr,
              status: 'cancelled',
              completed: false,
              cancellation_reason: isOneDay ? 'tomorrow_only' : 'created_for_future',
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString()
            }, { onConflict: 'user_id,routine_id,date' }),
          'assignRoutineToDate.hideToday'
        );
      }
    } else if (!routine && targetRoutineId) {
      const err = new Error('Routine not found or deleted');
      err.statusCode = 404;
      throw err;
    } else if (!routine) {
      const err = new Error('Either routineId or title is required');
      err.statusCode = 400;
      throw err;
    }

    const nowIso = new Date().toISOString();
    const savedComp = await this._exec(
      this.client
        .from(this.tables.completions)
        .upsert({
          id: crypto.randomUUID(),
          user_id: validUserId,
          routine_id: targetRoutineId,
          date: cleanDate,
          status: 'pending',
          completed: false,
          completed_at: null,
          postponed_to: null,
          cancellation_reason: null,
          carried_forward: false,
          created_at: nowIso,
          updated_at: nowIso
        }, { onConflict: 'user_id,routine_id,date' })
        .select('*')
        .single(),
      'assignRoutineToDate.upsertOccurrence'
    );

    return {
      routine,
      occurrence: formatCompletion(savedComp)
    };
  }

  async updateOccurrenceTitle(userId, { routineId, date, title, applyToFuture = false } = {}) {
    const validUserId = this._validateUserId(userId, 'updateOccurrenceTitle');
    const cleanDate = toYmdString(date);
    const todayStr = toYmdString(new Date());

    if (!title || typeof title !== 'string' || !title.trim()) {
      const err = new Error('Routine title cannot be empty');
      err.statusCode = 400;
      throw err;
    }
    const trimmedTitle = title.trim();
    if (trimmedTitle.length > 150) {
      const err = new Error('Routine title must not exceed 150 characters');
      err.statusCode = 400;
      throw err;
    }

    const routine = await this._requireOwnedRoutine(validUserId, routineId, 'updateOccurrenceTitle.verifyRoutine');

    const existingNextDay = await this.getNextDayRoutines(validUserId, { date: cleanDate });
    if (existingNextDay.routines.some(r => r.routineId !== routineId && r.title.toLowerCase() === trimmedTitle.toLowerCase())) {
      const err = new Error('A routine with this name already exists for tomorrow');
      err.statusCode = 409;
      throw err;
    }

    const oldTitle = routine.title;
    const nowIso = new Date().toISOString();

    if (applyToFuture) {
      if (cleanDate > todayStr) {
        const todayComp = await this._exec(
          this.client
            .from(this.tables.completions)
            .select('*')
            .eq('user_id', validUserId)
            .eq('routine_id', routineId)
            .eq('date', todayStr)
            .maybeSingle(),
          'updateOccurrenceTitle.fetchToday'
        );

        const todayReason = todayComp && todayComp.cancellation_reason === 'tomorrow_only'
          ? 'created_for_future'
          : (todayComp ? todayComp.cancellation_reason : null);

        await this._exec(
          this.client
            .from(this.tables.completions)
            .upsert({
              id: (todayComp && todayComp.id) || crypto.randomUUID(),
              user_id: validUserId,
              routine_id: routineId,
              date: todayStr,
              status: (todayComp && todayComp.status) || 'pending',
              completed: Boolean(todayComp && todayComp.completed),
              cancellation_reason: todayReason,
              title_override: (todayComp && todayComp.title_override) || oldTitle,
              created_at: (todayComp && todayComp.created_at) || nowIso,
              updated_at: nowIso
            }, { onConflict: 'user_id,routine_id,date' }),
          'updateOccurrenceTitle.preserveToday'
        );
      }

      // Clear stale future overrides >= cleanDate
      await this._exec(
        this.client
          .from(this.tables.completions)
          .update({ title_override: null, updated_at: nowIso })
          .eq('user_id', validUserId)
          .eq('routine_id', routineId)
          .gte('date', cleanDate),
        'updateOccurrenceTitle.clearFutureOverrides'
      );

      const updatedRoutineRow = await this._exec(
        this.client
          .from(this.tables.routines)
          .update({ title: trimmedTitle, updated_at: nowIso })
          .eq('id', routineId)
          .eq('user_id', validUserId)
          .select('*')
          .single(),
        'updateOccurrenceTitle.updateMasterRoutine'
      );
      routine.title = updatedRoutineRow.title;
      routine.endDate = null;
      routine.recurrence = 'daily';
      routine.updatedAt = updatedRoutineRow.updated_at;
    }

    const existingTarget = await this._exec(
      this.client
        .from(this.tables.completions)
        .select('*')
        .eq('user_id', validUserId)
        .eq('routine_id', routineId)
        .eq('date', cleanDate)
        .maybeSingle(),
      'updateOccurrenceTitle.fetchTarget'
    );

    const savedComp = await this._exec(
      this.client
        .from(this.tables.completions)
        .upsert({
          id: (existingTarget && existingTarget.id) || crypto.randomUUID(),
          user_id: validUserId,
          routine_id: routineId,
          date: cleanDate,
          status: (existingTarget && existingTarget.status) || 'pending',
          completed: Boolean(existingTarget && existingTarget.completed),
          completed_at: existingTarget ? existingTarget.completed_at : null,
          postponed_to: existingTarget ? existingTarget.postponed_to : null,
          cancellation_reason: existingTarget ? existingTarget.cancellation_reason : null,
          carried_forward: Boolean(existingTarget && existingTarget.carried_forward),
          original_date: existingTarget ? existingTarget.original_date : null,
          title_override: trimmedTitle,
          created_at: (existingTarget && existingTarget.created_at) || nowIso,
          updated_at: nowIso
        }, { onConflict: 'user_id,routine_id,date' })
        .select('*')
        .single(),
      'updateOccurrenceTitle.upsertTarget'
    );

    return {
      success: true,
      routineId,
      date: cleanDate,
      title: trimmedTitle,
      applyToFuture: Boolean(applyToFuture),
      occurrence: formatCompletion(savedComp),
      routine
    };
  }

  async removeOccurrenceFromDate(userId, { routineId, date } = {}) {
    const validUserId = this._validateUserId(userId, 'removeOccurrenceFromDate');
    const cleanDate = toYmdString(date);

    let routineRow = null;
    try {
      routineRow = await this._exec(
        this.client
          .from(this.tables.routines)
          .select('id, deleted_at')
          .eq('id', routineId)
          .eq('user_id', validUserId)
          .maybeSingle(),
        'removeOccurrenceFromDate.checkRoutine'
      );
    } catch (err) {
      if (err.code !== '22P02') throw err;
    }

    if (!routineRow || routineRow.deleted_at || routineRow.deletedAt) {
      // Parent deleted: clean up any orphaned completion for this date safely
      try {
        await this._exec(
          this.client
            .from(this.tables.completions)
            .delete()
            .eq('user_id', validUserId)
            .eq('routine_id', routineId)
            .eq('date', cleanDate),
          'removeOccurrenceFromDate.deleteOrphan'
        );
      } catch (err) {
        if (err.code !== '22P02') throw err;
      }
      return { success: true, routineId, date: cleanDate };
    }

    const nowIso = new Date().toISOString();
    // Use status='cancelled' + cancellation_reason='removed_from_tomorrow' to satisfy chk_smart_completions_status
    await this._exec(
      this.client
        .from(this.tables.completions)
        .upsert({
          id: crypto.randomUUID(),
          user_id: validUserId,
          routine_id: routineId,
          date: cleanDate,
          status: 'cancelled',
          completed: false,
          completed_at: null,
          cancellation_reason: 'removed_from_tomorrow',
          created_at: nowIso,
          updated_at: nowIso
        }, { onConflict: 'user_id,routine_id,date' }),
      'removeOccurrenceFromDate.upsertRemoval'
    );

    return { success: true, routineId, date: cleanDate };
  }

  // --- Streak Reset Operation ---

  async resetStreak(userId, { resetAt } = {}) {
    const validUserId = this._validateUserId(userId, 'resetStreak');
    const resetTimestamp = resetAt || new Date().toISOString();
    if (typeof resetTimestamp !== 'string' || isNaN(Date.parse(resetTimestamp))) {
      const err = new Error('resetAt must be a valid ISO timestamp');
      err.statusCode = 400;
      throw err;
    }

    const existing = await this.getSettings(validUserId);
    await this._upsertOptionalColumns(
      this.tables.settings,
      {
        user_id: validUserId,
        daily_summary_enabled: existing.dailySummaryEnabled,
        daily_summary_time: existing.dailySummaryTime,
        timezone: existing.timezone || 'UTC',
        streak_threshold: existing.streakThreshold || 80,
        streak_reset_at: resetTimestamp,
        updated_at: new Date().toISOString()
      },
      { onConflict: 'user_id' },
      ['timezone', 'streak_threshold', 'streak_reset_at'],
      null,
      'resetStreak'
    );

    return {
      success: true,
      resetAt: resetTimestamp,
      streaks: { currentStreak: 0, longestStreak: 0 }
    };
  }

  async setCompletion(userId, { routineId, date, completed, carriedForward = false, status, postponedTo, cancellationReason } = {}) {
    const validUserId = this._validateUserId(userId, 'setCompletion');
    const targetStatus = status || (completed ? 'completed' : 'pending');

    const { record } = await this.setRoutineStatus(validUserId, {
      routineId,
      date,
      status: targetStatus,
      postponedTo,
      cancellationReason
    });

    if (typeof carriedForward === 'boolean' && record && record.carriedForward !== carriedForward) {
      await this._exec(
        this.client
          .from(this.tables.completions)
          .update({ carried_forward: carriedForward, updated_at: new Date().toISOString() })
          .eq('id', record.id)
          .eq('user_id', validUserId),
        'setCompletion.updateCarriedForward'
      );
      record.carriedForward = carriedForward;
    }

    return record;
  }

  // --- Daily Summary Reports & 10-Day Retention ---

  async enforceHistoryRetention(userId, maxReports = 10) {
    const validUserId = this._validateUserId(userId, 'enforceHistoryRetention');
    const limit = typeof maxReports === 'number' && maxReports > 0 ? Math.floor(maxReports) : 10;

    const rows = await this._exec(
      this.client
        .from(this.tables.reports)
        .select('*')
        .eq('user_id', validUserId)
        .order('date', { ascending: false }),
      'enforceHistoryRetention.fetch'
    );

    const mapped = (Array.isArray(rows) ? rows : []).map(mapReportFromDb).filter(Boolean);
    const byDate = new Map();
    for (const rep of mapped) {
      const cleanDate = typeof rep.date === 'string' ? rep.date.slice(0, 10) : '';
      if (!cleanDate) continue;
      rep.date = cleanDate;
      const existing = byDate.get(cleanDate);
      if (!existing) {
        byDate.set(cleanDate, rep);
      } else {
        const prevTs = Date.parse(existing.updatedAt || existing.createdAt || '') || 0;
        const nextTs = Date.parse(rep.updatedAt || rep.createdAt || '') || 0;
        if (nextTs >= prevTs) {
          byDate.set(cleanDate, rep);
        }
      }
    }

    const sorted = Array.from(byDate.values())
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    const retained = sorted.slice(0, limit);
    const keepIds = new Set(retained.map(r => r.id).filter(Boolean));
    const excessIds = mapped.filter(r => r && r.id && !keepIds.has(r.id)).map(r => r.id);

    if (excessIds.length > 0) {
      await this._exec(
        this.client
          .from(this.tables.reports)
          .delete()
          .eq('user_id', validUserId)
          .in('id', excessIds),
        'enforceHistoryRetention.prune'
      );
    }

    return retained;
  }

  async getReports(userId, options = {}) {
    const validUserId = this._validateUserId(userId, 'getReports');
    const limit = typeof options?.limit === 'number' && options.limit > 0 ? Math.floor(options.limit) : 10;
    const selectCols = options?.summaryOnly ? REPORT_SUMMARY_COLUMNS : '*';

    let rows;
    try {
      rows = await this._exec(
        this.client
          .from(this.tables.reports)
          .select(selectCols)
          .eq('user_id', validUserId)
          .order('date', { ascending: false })
          .limit(limit + 1),
        'getReports.fetch'
      );
    } catch (err) {
      if (selectCols !== '*' && this._isMissingColumnError(err)) {
        rows = await this._exec(
          this.client
            .from(this.tables.reports)
            .select('*')
            .eq('user_id', validUserId)
            .order('date', { ascending: false })
            .limit(limit + 1),
          'getReports.fetchFallback'
        );
      } else {
        throw err;
      }
    }

    const mapped = (Array.isArray(rows) ? rows : []).map(mapReportFromDb).filter(Boolean);
    const seenDates = new Set();
    let hasDuplicates = false;
    for (const rep of mapped) {
      if (!rep.date || seenDates.has(rep.date)) {
        hasDuplicates = true;
        break;
      }
      seenDates.add(rep.date);
    }

    // Fast path: <= limit distinct rows returned in descending date order -> 1 bounded query, zero cleanup roundtrips
    if (mapped.length <= limit && !hasDuplicates) {
      return mapped;
    }

    const retained = await this.enforceHistoryRetention(validUserId, limit);
    return retained.slice(0, limit);
  }

  async getReport(userId, date) {
    const validUserId = this._validateUserId(userId, 'getReport');
    const cleanDate = toYmdString(date);
    const row = await this._exec(
      this.client
        .from(this.tables.reports)
        .select('*')
        .eq('user_id', validUserId)
        .eq('date', cleanDate)
        .maybeSingle(),
      'getReport'
    );
    return row ? mapReportFromDb(row) : null;
  }

  async saveReport(userId, reportData, { overwrite = true } = {}) {
    const validUserId = this._validateUserId(userId, 'saveReport');
    if (!reportData || typeof reportData !== 'object' || !reportData.date) {
      const err = new Error('Report date is required');
      err.statusCode = 400;
      throw err;
    }

    const cleanDate = toYmdString(reportData.date);
    const existing = await this.getReport(validUserId, cleanDate);
    if (existing && overwrite === false) {
      return existing;
    }

    const computed = computeReportFields(
      validUserId,
      { ...reportData, id: (existing && existing.id) || reportData.id },
      existing ? existing.createdAt : null
    );

    const dbPayload = {
      id: computed.id,
      user_id: validUserId,
      date: computed.date,
      total_routines: computed.totalRoutines,
      eligible_count: computed.eligibleCount,
      completed_count: computed.completedCount,
      incomplete_count: computed.incompleteCount,
      postponed_count: computed.postponedCount,
      cancelled_count: computed.cancelledCount,
      completion_rate: computed.completionRate,
      is_streak_qualified: computed.isStreakQualified,
      status: computed.status,
      status_badge: computed.statusBadge,
      closing_statement: computed.closingStatement,
      completed_routines: computed.completedRoutines,
      incomplete_routines: computed.incompleteRoutines,
      postponed_routines: computed.postponedRoutines,
      cancelled_routines: computed.cancelledRoutines,
      routines_snapshot: Array.isArray(computed.routinesSnapshot) ? computed.routinesSnapshot : [],
      is_reconciled: Boolean(computed.isReconciled),
      carry_forward_decision: computed.carryForwardDecision,
      created_at: computed.createdAt,
      updated_at: computed.updatedAt
    };

    const { data: upserted, usedSchemaFallback } = await this._mutateWithOptionalColumns(
      (rowPayload) => this.client
        .from(this.tables.reports)
        .upsert(rowPayload, { onConflict: 'user_id,date', ignoreDuplicates: !overwrite })
        .select('*')
        .maybeSingle(),
      dbPayload,
      ['status_badge', 'closing_statement', 'is_reconciled', 'routines_snapshot'],
      'saveReport'
    );

    await this.enforceHistoryRetention(validUserId, 10);

    if (upserted) {
      const mapped = mapReportFromDb(upserted);
      if (usedSchemaFallback) {
        mapped.routinesSnapshot = computed.routinesSnapshot;
        mapped.isReconciled = computed.isReconciled;
      }
      return mapped;
    }

    const refreshed = await this.getReport(validUserId, cleanDate);
    return refreshed || computed;
  }

  async _recordDeletedReportDates(validUserId, datesToAdd) {
    return this._withSettingsLock(validUserId, async () => {
      const cleanToAdd = normalizeDeletedReportDates(datesToAdd);
      if (cleanToAdd.length === 0) return [];

      for (let attempt = 0; attempt < 5; attempt++) {
        const currentRow = await this._exec(
          this.client
            .from(this.tables.settings)
            .select('*')
            .eq('user_id', validUserId)
            .maybeSingle(),
          'recordDeletedReportDates.read'
        );

        if (!currentRow) {
          const seedPayload = {
            user_id: validUserId,
            daily_summary_enabled: true,
            daily_summary_time: '22:00',
            timezone: 'UTC',
            streak_threshold: 80,
            streak_reset_at: null,
            deleted_report_dates: cleanToAdd,
            updated_at: new Date().toISOString()
          };
          const { data: seeded } = await this._mutateWithOptionalColumns(
            (rowPayload) => this.client
              .from(this.tables.settings)
              .upsert(rowPayload, { onConflict: 'user_id', ignoreDuplicates: true })
              .select('*')
              .maybeSingle(),
            seedPayload,
            ['timezone', 'streak_threshold', 'streak_reset_at', 'deleted_report_dates'],
            'recordDeletedReportDates.seed'
          );
          if (seeded) {
            return normalizeDeletedReportDates(seeded.deleted_report_dates);
          }
          continue;
        }

        const existingDates = normalizeDeletedReportDates(currentRow.deleted_report_dates);
        const mergedDates = normalizeDeletedReportDates([...existingDates, ...cleanToAdd]);
        if (mergedDates.length === existingDates.length) {
          return mergedDates;
        }

        const prevMs = currentRow.updated_at ? Date.parse(currentRow.updated_at) : 0;
        const nowMs = Date.now();
        const nextUpdatedAt = new Date(!isNaN(prevMs) && prevMs >= nowMs ? prevMs + 1 : nowMs).toISOString();
        const patch = {
          deleted_report_dates: mergedDates,
          updated_at: nextUpdatedAt
        };
        const { data: updated, usedSchemaFallback } = await this._mutateWithOptionalColumns(
          (rowPayload) => {
            let q = this.client
              .from(this.tables.settings)
              .update(rowPayload)
              .eq('user_id', validUserId);
            if (currentRow.updated_at) {
              q = q.eq('updated_at', currentRow.updated_at);
            }
            return q.select('*').maybeSingle();
          },
          patch,
          ['deleted_report_dates'],
          'recordDeletedReportDates.casUpdate'
        );

        if (usedSchemaFallback) {
          return mergedDates;
        }
        if (updated) {
          return normalizeDeletedReportDates(updated.deleted_report_dates);
        }
      }

      return cleanToAdd;
    });
  }

  async deleteReport(userId, reportId) {
    const validUserId = this._validateUserId(userId, 'deleteReport');
    if (!reportId || typeof reportId !== 'string') return false;

    const cleanTarget = reportId.trim();
    const isDate = YMD_RE.test(cleanTarget);
    let deletedRows;

    try {
      let query = this.client
        .from(this.tables.reports)
        .delete()
        .eq('user_id', validUserId);

      if (isDate) {
        query = query.eq('date', cleanTarget);
      } else {
        query = query.eq('id', cleanTarget);
      }

      deletedRows = await this._exec(query.select('id, date'), 'deleteReport');
    } catch (err) {
      if (err.code === '22P02') return false;
      throw err;
    }

    if (!Array.isArray(deletedRows) || deletedRows.length === 0) {
      return false;
    }

    const deletedDates = deletedRows
      .map(r => (typeof r.date === 'string' ? r.date.slice(0, 10) : r.date))
      .filter(Boolean);
    if (deletedDates.length > 0) {
      await this._recordDeletedReportDates(validUserId, deletedDates);
    }

    return true;
  }

  // --- Missed-Day Reconciliation & Zero-Gap Generation ---

  async reconcileDailyReports(userId, options = {}) {
    const validUserId = this._validateUserId(userId, 'reconcileDailyReports');
    const inflightKey = `${validUserId}|${options.localDate || ''}|${options.startDate || ''}|${options.endDate || ''}|${Boolean(options.forceToday)}`;
    if (!options.now && this._inFlightReconcile.has(inflightKey)) {
      return this._inFlightReconcile.get(inflightKey);
    }

    const run = this._runReconcileDailyReports(validUserId, options).finally(() => {
      this._inFlightReconcile.delete(inflightKey);
    });
    if (!options.now) {
      this._inFlightReconcile.set(inflightKey, run);
    }
    return run;
  }

  async _runReconcileDailyReports(validUserId, options = {}) {
    const [userSettings, userRoutines, userCompletions, existingReports] = await Promise.all([
      this.getSettings(validUserId),
      this.getRoutines(validUserId),
      this.getAllCompletions(validUserId),
      this._exec(
        this.client
          .from(this.tables.reports)
          .select('id, date, updated_at, created_at')
          .eq('user_id', validUserId)
          .order('date', { ascending: true }),
        'reconcileDailyReports.fetchReports'
      ).then(rows => (Array.isArray(rows) ? rows.map(r => ({
        id: r.id,
        date: typeof r.date === 'string' ? r.date.slice(0, 10) : r.date,
        updatedAt: r.updated_at || r.updatedAt || null,
        createdAt: r.created_at || r.createdAt || null
      })) : []))
    ]);

    const tz = options.timezone || userSettings.timezone || 'UTC';
    const now = options.now instanceof Date ? options.now : (options.now ? new Date(options.now) : new Date());
    const currentLocalDate = options.localDate || getLocalYmdInTimezone(now, tz);
    const currentLocalTime = options.currentTime || getLocalTimeInTimezone(now, tz);
    const targetReportTime = options.reportTime || userSettings.dailySummaryTime || '22:00';
    const maxLookbackDays = typeof options.maxLookbackDays === 'number' && options.maxLookbackDays > 0
      ? Math.min(options.maxLookbackDays, 90)
      : 30;

    const existingDateSet = new Set(existingReports.map(r => r.date));
    const deletedDateSet = new Set(Array.isArray(userSettings.deletedReportDates) ? userSettings.deletedReportDates : []);
    const compByDateRoutine = new Map();
    for (const c of userCompletions) {
      compByDateRoutine.set(`${c.date}|${c.routineId}`, c);
    }

    let earliestYmd = options.startDate ? toYmdString(options.startDate) : currentLocalDate;
    if (!options.startDate) {
      for (const r of userRoutines) {
        const createdYmd = (r.createdAt || '').slice(0, 10);
        if (createdYmd && createdYmd < earliestYmd) earliestYmd = createdYmd;
      }
      for (const rep of existingReports) {
        if (rep.date && rep.date < earliestYmd) earliestYmd = rep.date;
      }
    }

    const minAllowedDate = addDays(currentLocalDate, -maxLookbackDays);
    if (earliestYmd < minAllowedDate) earliestYmd = minAllowedDate;

    const maxEndDate = options.endDate ? toYmdString(options.endDate) : currentLocalDate;
    const pendingPayloads = [];
    const pendingComputed = [];
    let cursor = earliestYmd;

    while (cursor <= maxEndDate) {
      if (!existingDateSet.has(cursor) && !deletedDateSet.has(cursor)) {
        const isToday = cursor === currentLocalDate;
        const shouldGenerate = !isToday || Boolean(options.forceToday) || (currentLocalTime >= targetReportTime);

        if (shouldGenerate) {
          const applicableRoutines = userRoutines.filter(r => {
            const comp = compByDateRoutine.get(`${cursor}|${r.id}`);
            if (comp && (
              comp.status === 'removed' ||
              (comp.status === 'cancelled' && ['created_for_future', 'tomorrow_only', 'removed_from_tomorrow', 'removed_from_today', 'removed_from_occurrence'].includes(String(comp.cancellationReason || '').trim().toLowerCase()))
            )) {
              return false;
            }
            const hasActivity = comp && (comp.completed || (comp.status && comp.status !== 'pending'));
            if (!hasActivity && r.createdAt) {
              const createdYmd = getLocalYmdInTimezone(new Date(r.createdAt), tz);
              if (createdYmd && createdYmd > cursor) return false;
            }
            if (r.startDate && r.startDate > cursor) return false;
            if (r.endDate && r.endDate < cursor) return false;
            return true;
          });

          const completedTitles = [];
          const incompleteTitles = [];
          const cancelledTitles = [];
          const routinesSnapshot = [];

          for (const r of applicableRoutines) {
            const comp = compByDateRoutine.get(`${cursor}|${r.id}`);
            const rowStatus = comp && (comp.completed || comp.status === 'completed')
              ? 'completed'
              : (comp && (comp.status === 'cancelled' || comp.status === 'removed') ? 'cancelled' : 'incomplete');
            if (rowStatus === 'completed') {
              completedTitles.push(r.title);
            } else if (rowStatus === 'cancelled') {
              cancelledTitles.push(r.title);
            } else {
              incompleteTitles.push(r.title);
            }
            routinesSnapshot.push({
              id: r.id,
              title: r.title,
              completed: rowStatus === 'completed',
              status: rowStatus
            });
          }

          const totalCount = applicableRoutines.length;
          const eligibleCount = Math.max(0, totalCount - cancelledTitles.length);
          const completedCount = completedTitles.length;
          const incompleteCount = incompleteTitles.length;
          const rate = eligibleCount > 0 ? Math.round((completedCount / eligibleCount) * 100) : 0;

          const computed = computeReportFields(validUserId, {
            date: cursor,
            totalRoutines: totalCount,
            completedRoutines: completedTitles,
            completedCount,
            incompleteRoutines: incompleteTitles,
            incompleteCount,
            cancelledRoutines: cancelledTitles,
            cancelledCount: cancelledTitles.length,
            completionRate: rate,
            routinesSnapshot,
            carryForwardDecision: 'pending',
            isReconciled: true
          });

          pendingComputed.push(computed);
          pendingPayloads.push({
            id: computed.id,
            user_id: validUserId,
            date: computed.date,
            total_routines: computed.totalRoutines,
            eligible_count: computed.eligibleCount,
            completed_count: computed.completedCount,
            incomplete_count: computed.incompleteCount,
            postponed_count: computed.postponedCount,
            cancelled_count: computed.cancelledCount,
            completion_rate: computed.completionRate,
            is_streak_qualified: computed.isStreakQualified,
            status: computed.status,
            status_badge: computed.statusBadge,
            closing_statement: computed.closingStatement,
            completed_routines: computed.completedRoutines,
            incomplete_routines: computed.incompleteRoutines,
            postponed_routines: computed.postponedRoutines,
            cancelled_routines: computed.cancelledRoutines,
            routines_snapshot: computed.routinesSnapshot,
            is_reconciled: true,
            carry_forward_decision: computed.carryForwardDecision,
            created_at: computed.createdAt,
            updated_at: computed.updatedAt
          });
          existingDateSet.add(cursor);
        }
      }
      cursor = addDays(cursor, 1);
    }

    let generated = [];
    if (pendingPayloads.length > 0) {
      const { data: upsertedRows, usedSchemaFallback } = await this._mutateWithOptionalColumns(
        (rowsPayload) => this.client
          .from(this.tables.reports)
          .upsert(rowsPayload, { onConflict: 'user_id,date', ignoreDuplicates: true })
          .select('*'),
        pendingPayloads,
        ['status_badge', 'closing_statement', 'is_reconciled', 'routines_snapshot'],
        'reconcileDailyReports.batchUpsert'
      );

      if (Array.isArray(upsertedRows) && upsertedRows.length > 0) {
        const computedByDate = new Map(pendingComputed.map(c => [c.date, c]));
        generated = upsertedRows.map(row => {
          const mapped = mapReportFromDb(row);
          if (usedSchemaFallback && mapped && computedByDate.has(mapped.date)) {
            const orig = computedByDate.get(mapped.date);
            mapped.routinesSnapshot = orig.routinesSnapshot;
            mapped.isReconciled = true;
          }
          return mapped;
        }).filter(Boolean);
      } else {
        generated = pendingComputed;
      }

      if (existingDateSet.size > 10) {
        await this.enforceHistoryRetention(validUserId, 10);
      }
    }

    return {
      userId: validUserId,
      reconciledCount: generated.length,
      reconciledDatesCount: generated.length,
      generatedReports: generated,
      reports: generated
    };
  }

  // --- Settings ---

  async getSettings(userId) {
    const validUserId = this._validateUserId(userId, 'getSettings');
    const row = await this._exec(
      this.client
        .from(this.tables.settings)
        .select('*')
        .eq('user_id', validUserId)
        .maybeSingle(),
      'getSettings'
    );
    return mapSettingsFromDb(row);
  }

  async saveSettings(userId, settings = {}) {
    const validUserId = this._validateUserId(userId, 'saveSettings');
    const existing = await this.getSettings(validUserId);
    const hasExplicitDeletedDates = settings.deletedReportDates !== undefined || settings.deleted_report_dates !== undefined;
    const rawDeletedDates = settings.deletedReportDates !== undefined
      ? settings.deletedReportDates
      : settings.deleted_report_dates;
    const deletedReportDates = hasExplicitDeletedDates
      ? normalizeDeletedReportDates(rawDeletedDates)
      : normalizeDeletedReportDates(existing.deletedReportDates);

    const payload = {
      user_id: validUserId,
      daily_summary_enabled: typeof settings.dailySummaryEnabled === 'boolean'
        ? settings.dailySummaryEnabled
        : existing.dailySummaryEnabled,
      daily_summary_time: typeof settings.dailySummaryTime === 'string' && settings.dailySummaryTime.trim()
        ? settings.dailySummaryTime.trim()
        : existing.dailySummaryTime,
      timezone: typeof settings.timezone === 'string' && settings.timezone.trim()
        ? settings.timezone.trim()
        : (existing.timezone || 'UTC'),
      streak_threshold: typeof settings.streakThreshold === 'number' && settings.streakThreshold >= 1 && settings.streakThreshold <= 100
        ? Math.round(settings.streakThreshold)
        : (existing.streakThreshold || 80),
      streak_reset_at: settings.streakResetAt !== undefined
        ? settings.streakResetAt
        : (existing.streakResetAt || null),
      deleted_report_dates: deletedReportDates,
      updated_at: new Date().toISOString()
    };

    const saved = await this._upsertOptionalColumns(
      this.tables.settings,
      payload,
      { onConflict: 'user_id' },
      ['timezone', 'streak_threshold', 'streak_reset_at', 'deleted_report_dates'],
      'single',
      'saveSettings'
    );

    return mapSettingsFromDb(saved);
  }
}

module.exports = {
  SupabaseSmartListAdapter,
  formatCompletion,
  computeReportFields,
  mapReportFromDb,
  mapSettingsFromDb,
  mapRoutineFromDb,
  UUID_RE
};
