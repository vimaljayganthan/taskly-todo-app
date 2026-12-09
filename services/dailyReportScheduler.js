/**
 * Taskly Daily Routine Summary Scheduler (Backend Service)
 *
 * Responsibilities:
 * 1. Background scheduled execution according to each user's configured local time and timezone.
 * 2. Automated reconciliation of missed days when the server or user becomes available.
 * 3. Deterministic ticking mechanism (processTick) for automated testing and scheduled jobs.
 * 4. Idempotent report generation without duplicating or overwriting existing historical reports.
 * 5. Production Supabase customer account discovery and multi-user processing.
 * 6. Graceful fallback to local storage in non-production / offline mode.
 */

const crypto = require('crypto');
const SmartListStore = require('../storage/smartListStore');
const HabitStreakService = require('./habitStreakService');
const {
  STAGING_SUPABASE_REF,
  DISCONTINUED_STAGING_SUPABASE_REF,
  isStagingMode,
  validateStagingSupabaseUrl
} = require('./envConfig');
const {
  getLocalYmdInTimezone,
  getLocalTimeInTimezone,
  addDays,
  toYmdString
} = HabitStreakService;

// Discontinued Developer / Staging Supabase project reference (strictly forbidden)
const FORBIDDEN_STAGING_SUPABASE_ID = DISCONTINUED_STAGING_SUPABASE_REF;

class DailyReportScheduler {
  constructor() {
    this.intervalId = null;
    this.isRunning = false;
    this.tickIntervalMs = 60000; // 1 minute default
    this.testClient = null;
  }

  /**
   * Set or reset mock Supabase client for unit testing.
   */
  setTestClient(mockClient) {
    this.testClient = mockClient || null;
  }

  /**
   * Resolve an administrative Supabase client for multi-user account discovery and report generation.
   * Enforces security block against discontinued staging Supabase (mbmqybxwibvqzomssopw).
   */
  getSupabaseAdminClient() {
    if (this.testClient) {
      return this.testClient;
    }

    const supabaseUrl = process.env.SUPABASE_URL;
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.CUSTOMER_SUPABASE_SERVICE_ROLE_KEY;

    if (!supabaseUrl || !serviceRoleKey) {
      return null;
    }

    const cleanedUrl = supabaseUrl.trim();
    if (cleanedUrl.includes(FORBIDDEN_STAGING_SUPABASE_ID)) {
      throw new Error(
        `[DailyReportScheduler Security Violation] Attempted connection to discontinued developer/staging Supabase instance: ${FORBIDDEN_STAGING_SUPABASE_ID}`
      );
    }

    if (isStagingMode(process.env)) {
      validateStagingSupabaseUrl(
        cleanedUrl,
        process.env.TASKLY_EXPECTED_SUPABASE_REF || STAGING_SUPABASE_REF
      );
    }

    try {
      const { createClient } = require('@supabase/supabase-js');
      return createClient(cleanedUrl, serviceRoleKey, {
        auth: { persistSession: false }
      });
    } catch (err) {
      console.error('[DailyReportScheduler] Failed to initialize Supabase client:', err.message);
      return null;
    }
  }

  /**
   * Run a single reconciliation and generation tick.
   * If an administrative Supabase client is available (or testClient is set), processes
   * customer accounts directly against Supabase. Otherwise falls back to local SmartListStore.
   */
  async processTick({ now = new Date(), userId = null, forceToday = false } = {}) {
    if (this.isTickInProgress && !userId) {
      return { success: true, skipped: true, processedUsersCount: 0, reconciledReports: 0 };
    }
    this.isTickInProgress = true;
    try {
      const supabase = this.getSupabaseAdminClient();
      if (supabase) {
        return await this.processTickSupabase({ supabase, now, userId, forceToday });
      }
      return await this.processTickLocal({ now, userId, forceToday });
    } catch (err) {
      console.error('[DailyReportScheduler] Tick error:', err.message);
      return {
        success: false,
        error: err.message
      };
    } finally {
      this.isTickInProgress = false;
    }
  }

  /**
   * Production Supabase execution: discovers customer accounts from Supabase, loads settings,
   * evaluates timezone thresholds, and reconciles reports idempotently.
   */
  async processTickSupabase({ supabase, now = new Date(), userId = null, forceToday = false }) {
    let userList = [];

    if (userId) {
      userList = [userId];
    } else {
      const discoveredUserIds = new Set();
      const discoveryErrors = [];

      // 1. Optional supplementary discovery from GoTrue auth.admin API.
      //    Unlike the PostgreSQL table queries below, auth.admin.listUsers is optional
      //    by design: restricted/non-admin clients and test mocks may omit it or deny
      //    GoTrue admin access, so its absence or admin-API unavailability does not
      //    invalidate PostgreSQL table discovery.
      if (supabase.auth && supabase.auth.admin && typeof supabase.auth.admin.listUsers === 'function') {
        try {
          const authRes = await supabase.auth.admin.listUsers({ page: 1, perPage: 1000 });
          if (authRes && authRes.error) {
            console.warn(
              '[DailyReportScheduler] Optional auth.admin.listUsers unavailable:',
              authRes.error.message || authRes.error
            );
          } else if (authRes && authRes.data && Array.isArray(authRes.data.users)) {
            authRes.data.users.forEach(u => {
              if (u && u.id) discoveredUserIds.add(u.id);
            });
          }
        } catch (authErr) {
          console.warn(
            '[DailyReportScheduler] Optional auth.admin.listUsers notice:',
            authErr && authErr.message ? authErr.message : String(authErr)
          );
        }
      }

      // 2. Authoritative database table discovery across smart_routine_settings,
      //    smart_routines, and todos. Any returned Supabase { error }, thrown exception,
      //    or malformed response means the user list cannot be reliably established and
      //    must fail closed rather than fabricating a partial or zero-user success result.
      const requiredDiscoveryTables = ['smart_routine_settings', 'smart_routines', 'todos'];
      const PAGE_SIZE = 1000;
      for (const tableName of requiredDiscoveryTables) {
        try {
          let offset = 0;
          let fetchedAny = false;
          while (true) {
            let query = supabase.from(tableName).select('user_id');
            const supportsRange = Boolean(query && typeof query.range === 'function');
            if (supportsRange) {
              query = query.range(offset, offset + PAGE_SIZE - 1);
            }
            const res = await query;
            if (res && res.error) {
              const msg = res.error.message || res.error.details || res.error.code || String(res.error);
              discoveryErrors.push(`${tableName}: ${msg}`);
              break;
            } else if (res && Array.isArray(res.data)) {
              fetchedAny = true;
              res.data.forEach(r => {
                if (r && r.user_id) discoveredUserIds.add(r.user_id);
              });
              if (!supportsRange || res.data.length < PAGE_SIZE) {
                break;
              }
              offset += PAGE_SIZE;
            } else {
              if (!fetchedAny) {
                discoveryErrors.push(`${tableName}: unexpected empty or non-array response`);
              }
              break;
            }
          }
        } catch (err) {
          discoveryErrors.push(`${tableName}: ${err && err.message ? err.message : String(err)}`);
        }
      }

      if (discoveryErrors.length > 0) {
        const combinedError = `Account discovery failed across required Supabase source(s): ${discoveryErrors.join('; ')}`;
        console.error(`[DailyReportScheduler] ${combinedError}`);
        return {
          success: false,
          error: combinedError,
          discoveryErrors,
          processedUsersCount: 0,
          reconciledReports: 0,
          results: []
        };
      }

      userList = Array.from(discoveredUserIds).filter(Boolean);
    }

    const results = [];

    for (const targetUserId of userList) {
      // 1. Load user settings (fail closed on DB errors to avoid bypassing disabled flag or deleted_report_dates)
      let settings = {
        daily_summary_enabled: true,
        daily_summary_time: '22:00',
        timezone: 'UTC'
      };
      let settingsFetchFailed = false;
      let settingsFetchError = null;

      try {
        const { data: settingsData, error: settingsErr } = await supabase
          .from('smart_routine_settings')
          .select('*')
          .eq('user_id', targetUserId)
          .limit(1);

        if (settingsErr) {
          settingsFetchFailed = true;
          settingsFetchError = settingsErr.message || String(settingsErr);
        } else if (Array.isArray(settingsData) && settingsData[0]) {
          settings = { ...settings, ...settingsData[0] };
        }
      } catch (err) {
        settingsFetchFailed = true;
        settingsFetchError = err.message || String(err);
      }

      if (settingsFetchFailed) {
        console.warn(`[DailyReportScheduler] Skipping user ${targetUserId} due to settings fetch error:`, settingsFetchError);
        results.push({
          userId: targetUserId,
          reconciledCount: 0,
          reports: [],
          skippedDueToError: true,
          error: settingsFetchError
        });
        continue;
      }

      const isEnabled = settings.daily_summary_enabled !== false && settings.dailySummaryEnabled !== false;
      if (!isEnabled) {
        continue;
      }

      const tz = settings.timezone || 'UTC';
      const targetReportTime = settings.daily_summary_time || settings.dailySummaryTime || '22:00';
      const localYmd = getLocalYmdInTimezone(now, tz);
      const localHm = getLocalTimeInTimezone(now, tz);

      // 2. Fetch routines for this user (abort user on DB error to prevent false 0-routine reports)
      let routines = [];
      let routinesFetchFailed = false;
      let routinesFetchError = null;
      try {
        const { data: routineRows, error: routinesErr } = await supabase
          .from('smart_routines')
          .select('*')
          .eq('user_id', targetUserId);
        if (routinesErr) {
          routinesFetchFailed = true;
          routinesFetchError = routinesErr.message || String(routinesErr);
        } else if (Array.isArray(routineRows)) {
          routines = routineRows.filter(r => !r.deleted_at && !r.deletedAt);
        }
      } catch (err) {
        routinesFetchFailed = true;
        routinesFetchError = err.message || String(err);
      }

      if (routinesFetchFailed) {
        console.warn(`[DailyReportScheduler] Skipping user ${targetUserId} due to routines fetch error:`, routinesFetchError);
        results.push({
          userId: targetUserId,
          reconciledCount: 0,
          reports: [],
          skippedDueToError: true,
          error: routinesFetchError
        });
        continue;
      }

      // 3. Fetch existing reports to ensure idempotency (never duplicate or overwrite)
      let existingReports = [];
      let reportsFetchFailed = false;
      let reportsFetchError = null;
      try {
        const { data: reportRows, error: reportsErr } = await supabase
          .from('smart_routine_reports')
          .select('*')
          .eq('user_id', targetUserId)
          .order('date', { ascending: true });
        if (reportsErr) {
          reportsFetchFailed = true;
          reportsFetchError = reportsErr.message || String(reportsErr);
        } else if (Array.isArray(reportRows)) {
          existingReports = reportRows;
        }
      } catch (err) {
        reportsFetchFailed = true;
        reportsFetchError = err.message || String(err);
      }

      if (reportsFetchFailed) {
        console.warn(`[DailyReportScheduler] Skipping user ${targetUserId} due to reports fetch error:`, reportsFetchError);
        results.push({
          userId: targetUserId,
          reconciledCount: 0,
          reports: [],
          skippedDueToError: true,
          error: reportsFetchError
        });
        continue;
      }

      const existingDates = new Set(
        existingReports
          .map(r => (typeof r.date === 'string' ? r.date.slice(0, 10) : r.date))
          .filter(Boolean)
      );

      let rawDeletedDates = settings.deleted_report_dates !== undefined
        ? settings.deleted_report_dates
        : settings.deletedReportDates;
      if (typeof rawDeletedDates === 'string') {
        try { rawDeletedDates = JSON.parse(rawDeletedDates); } catch (_) { rawDeletedDates = []; }
      }
      const deletedDates = new Set(
        Array.isArray(rawDeletedDates)
          ? rawDeletedDates.map(d => (typeof d === 'string' ? d.trim().slice(0, 10) : '')).filter(Boolean)
          : []
      );

      // 4. Determine reconciliation date bounds
      let startDate = localYmd;
      if (existingReports.length > 0) {
        const minReportDate = existingReports.reduce((earliest, r) => {
          const d = typeof r.date === 'string' ? r.date.slice(0, 10) : r.date;
          return (d && d < earliest) ? d : earliest;
        }, localYmd);
        if (minReportDate < startDate) startDate = minReportDate;
      }
      if (routines.length > 0) {
        const minRoutineDate = routines.reduce((earliest, r) => {
          const d = (r.created_at || r.createdAt || '').slice(0, 10);
          return (d && d < earliest) ? d : earliest;
        }, localYmd);
        if (minRoutineDate < startDate) startDate = minRoutineDate;
      }

      // Restrict lookback to reasonable window (e.g. 30 days) to prevent unbounded backfills
      const lookbackLimit = addDays(localYmd, -30);
      if (startDate < lookbackLimit) {
        startDate = lookbackLimit;
      }

      const isPastSummaryTime = localHm >= targetReportTime;
      const maxEndDate = (isPastSummaryTime || forceToday) ? localYmd : addDays(localYmd, -1);

      const userReconciledReports = [];
      let cursor = startDate;

      // Collect missing dates first so completions can be fetched in one bounded range query (avoiding N+1 roundtrips)
      const missingDates = [];
      while (cursor <= maxEndDate) {
        if (!existingDates.has(cursor) && !deletedDates.has(cursor)) {
          missingDates.push(cursor);
        }
        cursor = addDays(cursor, 1);
      }

      let prefetchedCompletionsByDate = null;
      let rangeFetchFailed = false;
      if (missingDates.length > 1) {
        try {
          const baseCompQuery = supabase
            .from('smart_routine_completions')
            .select('*')
            .eq('user_id', targetUserId);
          if (baseCompQuery && typeof baseCompQuery.gte === 'function' && typeof baseCompQuery.lte === 'function') {
            const { data: rangeRows, error: rangeErr } = await baseCompQuery
              .gte('date', missingDates[0])
              .lte('date', missingDates[missingDates.length - 1]);
            if (rangeErr) {
              console.warn(`[DailyReportScheduler] Range completions fetch failed for user ${targetUserId}:`, rangeErr.message || rangeErr);
              rangeFetchFailed = true;
            } else if (Array.isArray(rangeRows)) {
              prefetchedCompletionsByDate = new Map();
              for (const row of rangeRows) {
                const rowDate = typeof row.date === 'string' ? row.date.slice(0, 10) : row.date;
                if (!rowDate) continue;
                if (!prefetchedCompletionsByDate.has(rowDate)) {
                  prefetchedCompletionsByDate.set(rowDate, []);
                }
                prefetchedCompletionsByDate.get(rowDate).push(row);
              }
            }
          }
        } catch (rangeCatchErr) {
          console.warn(`[DailyReportScheduler] Range completions exception for user ${targetUserId}:`, rangeCatchErr.message);
          rangeFetchFailed = true;
        }
      }

      for (const targetDate of missingDates) {
        cursor = targetDate;
        if (rangeFetchFailed && prefetchedCompletionsByDate === null && missingDates.length > 1) {
          continue;
        }
        let completions = [];
        let completionFetchFailed = false;
        if (prefetchedCompletionsByDate !== null) {
          completions = prefetchedCompletionsByDate.get(cursor) || [];
        } else {
          // Single-day lookup or fallback when minimal mock client lacks .gte()/.lte()
          try {
            const { data: completionRows, error: compErr } = await supabase
              .from('smart_routine_completions')
              .select('*')
              .eq('user_id', targetUserId)
              .eq('date', cursor);
            if (compErr) {
              console.warn(`[DailyReportScheduler] Skipping ${cursor} for user ${targetUserId} due to completions fetch error:`, compErr.message || compErr);
              completionFetchFailed = true;
            } else if (Array.isArray(completionRows)) {
              completions = completionRows;
            }
          } catch (compCatchErr) {
            console.warn(`[DailyReportScheduler] Skipping ${cursor} for user ${targetUserId} due to exception:`, compCatchErr.message);
            completionFetchFailed = true;
          }
        }

        if (completionFetchFailed) {
          continue;
        }

        const compMap = new Map();
          completions.forEach(c => {
            const rId = c.routine_id || c.routineId;
            if (rId) compMap.set(rId, c);
          });

          // Filter eligible routines for date cursor
          const eligibleRoutines = routines.filter(r => {
            const createdYmd = (r.created_at || r.createdAt || '').slice(0, 10);
            if (createdYmd && createdYmd > cursor) {
              const comp = compMap.get(r.id);
              if (!comp) return false;
            }
            const startYmd = r.start_date || r.startDate;
            if (startYmd && toYmdString(startYmd) > cursor) return false;
            const endYmd = r.end_date || r.endDate;
            if (endYmd && toYmdString(endYmd) < cursor) return false;
            return true;
          });

          const totalCount = eligibleRoutines.length;
          const completedRoutines = [];
          const incompleteRoutines = [];
          const postponedRoutines = [];
          const cancelledRoutines = [];

          eligibleRoutines.forEach(r => {
            const c = compMap.get(r.id);
            const displayTitle = (c && (c.title_override || c.titleOverride || c.title)) || r.title;
            const normalizedStatus = c
              ? (c.status === 'completed' || (!c.status && c.completed === true)
                  ? 'completed'
                  : (c.status === 'postponed'
                      ? 'postponed'
                      : (c.status === 'cancelled' || c.status === 'removed' || c.removed === true
                          ? 'cancelled'
                          : (c.completed === true ? 'completed' : 'pending'))))
              : 'pending';

            if (normalizedStatus === 'completed') {
              completedRoutines.push(displayTitle);
            } else if (normalizedStatus === 'postponed') {
              postponedRoutines.push(displayTitle);
            } else if (normalizedStatus === 'cancelled') {
              cancelledRoutines.push(displayTitle);
            } else {
              incompleteRoutines.push(displayTitle);
            }
          });

          const completedCount = completedRoutines.length;
          const incompleteCount = incompleteRoutines.length;
          const postponedCount = postponedRoutines.length;
          const cancelledCount = cancelledRoutines.length;
          const eligibleCount = Math.max(0, totalCount - cancelledCount);
          const completionRate = eligibleCount > 0 ? Math.round((completedCount / eligibleCount) * 100) : 0;
          // 80% rule with > 0 completed eligible routines; all-postponed (rate=0) and all-cancelled (eligibleCount=0) never qualify
          const isStreakQualified = (eligibleCount > 0) && (completedCount > 0) && (completionRate >= 80);

          let status = 'Not Started';
          let statusBadge = 'Not Started';

          if (totalCount === 0) {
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

          const reportId = crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex');
          const reportPayload = {
            id: reportId,
            user_id: targetUserId,
            date: cursor,
            total_routines: totalCount,
            eligible_count: eligibleCount,
            completed_count: completedCount,
            incomplete_count: incompleteCount,
            postponed_count: postponedCount,
            cancelled_count: cancelledCount,
            completion_rate: completionRate,
            is_streak_qualified: isStreakQualified,
            status: status,
            status_badge: statusBadge,
            completed_routines: completedRoutines,
            incomplete_routines: incompleteRoutines,
            postponed_routines: postponedRoutines,
            cancelled_routines: cancelledRoutines,
            carry_forward_decision: 'pending',
            created_at: new Date().toISOString()
          };

          try {
            let { error: upsertErr } = await supabase
              .from('smart_routine_reports')
              .upsert(reportPayload, { onConflict: 'user_id,date', ignoreDuplicates: true });

            if (upsertErr && /status_badge/i.test(String(upsertErr.message || upsertErr.details || '')) && (upsertErr.code === '42703' || upsertErr.code === 'PGRST204' || !upsertErr.code)) {
              const { status_badge: _dropBadge, ...fallbackPayload } = reportPayload;
              const retryRes = await supabase
                .from('smart_routine_reports')
                .upsert(fallbackPayload, { onConflict: 'user_id,date', ignoreDuplicates: true });
              upsertErr = retryRes.error;
            }

            if (!upsertErr) {
              existingDates.add(cursor);
              userReconciledReports.push(reportPayload);
            } else {
              console.error(`[DailyReportScheduler] Upsert error for user ${targetUserId} date ${cursor}:`, upsertErr.message || upsertErr);
            }
          } catch (insertErr) {
            console.error(`[DailyReportScheduler] Error upserting report for user ${targetUserId} date ${cursor}:`, insertErr.message);
          }
      }

      // Enforce strict 10-day rolling history limit in Supabase (Build 16)
      try {
        const { data: allUserReports, error: retErr } = await supabase
          .from('smart_routine_reports')
          .select('id, date')
          .eq('user_id', targetUserId)
          .order('date', { ascending: false });

        if (!retErr && Array.isArray(allUserReports) && allUserReports.length > 10) {
          const pruneIds = allUserReports.slice(10).map(r => r.id);
          const { error: pruneErr } = await supabase
            .from('smart_routine_reports')
            .delete()
            .in('id', pruneIds)
            .eq('user_id', targetUserId);
          if (pruneErr) {
            console.warn(`[DailyReportScheduler] Supabase 10-day retention prune error for user ${targetUserId}:`, pruneErr.message || pruneErr);
          }
        }
      } catch (retentionErr) {
        console.warn(`[DailyReportScheduler] Supabase 10-day retention pruning error for user ${targetUserId}:`, retentionErr.message);
      }

      results.push({
        userId: targetUserId,
        reconciledCount: userReconciledReports.length,
        reports: userReconciledReports
      });
    }

    const totalReconciled = results.reduce((acc, r) => acc + (r.reconciledCount || 0), 0);

    return {
      success: true,
      processedUsersCount: userList.length,
      reconciledReports: totalReconciled,
      results
    };
  }

  /**
   * Local development and offline fallback execution using SmartListStore.
   */
  async processTickLocal({ now = new Date(), userId = null, forceToday = false }) {
    const data = await SmartListStore.getAllDataForAudit();
    const allUserIds = new Set([
      ...Object.keys(data.settings || {}),
      ...(data.routines || []).map(r => r.userId || r.user_id).filter(Boolean),
      ...(data.reports || []).map(r => r.userId || r.user_id).filter(Boolean)
    ]);

    if (userId) {
      allUserIds.add(userId);
    }

    const userList = userId ? [userId] : Array.from(allUserIds);
    const results = [];

    for (const targetUserId of userList) {
      const settings = await SmartListStore.getSettings(targetUserId);
      if (settings.dailySummaryEnabled === false) {
        continue;
      }

      const tz = settings.timezone || 'UTC';
      const targetReportTime = settings.dailySummaryTime || '22:00';
      const localYmd = getLocalYmdInTimezone(now, tz);
      const localHm = getLocalTimeInTimezone(now, tz);

      const res = await SmartListStore.reconcileDailyReports(targetUserId, {
        now,
        localDate: localYmd,
        currentTime: localHm,
        timezone: tz,
        reportTime: targetReportTime,
        forceToday
      });

      results.push(res);
      await SmartListStore.enforceHistoryRetention(targetUserId, 10);
    }

    const totalReconciled = results.reduce((acc, r) => acc + (r.reconciledCount || 0), 0);

    return {
      success: true,
      processedUsersCount: userList.length,
      reconciledReports: totalReconciled,
      results
    };
  }

  /**
   * Reconcile a single user's routine reports immediately.
   */
  async reconcileUser(userId, { now = new Date(), forceToday = false } = {}) {
    return this.processTick({ now, userId, forceToday });
  }

  /**
   * Start the periodic background scheduler (Local development only).
   * Automatically disabled in production / Vercel in favor of Vercel Cron.
   */
  start(intervalMs = 60000) {
    if (this.isRunning) return;

    const isVercel = Boolean(process.env.VERCEL || process.env.VERCEL_ENV);
    const isProduction = process.env.NODE_ENV === 'production' || isVercel;

    if (isStagingMode(process.env) || process.env.ENABLE_LOCAL_SCHEDULER === 'false') {
      console.log('[DailyReportScheduler] In-memory scheduler explicitly disabled in staging mode.');
      return;
    }

    if (isProduction && process.env.ENABLE_LOCAL_SCHEDULER !== 'true') {
      console.log('[DailyReportScheduler] In-memory scheduler disabled in production/Vercel in favor of Vercel Cron.');
      return;
    }

    this.tickIntervalMs = intervalMs;
    this.isRunning = true;

    // Run first tick after small delay
    setTimeout(() => {
      if (this.isRunning) {
        this.processTick().catch(() => {});
      }
    }, 1000);

    this.intervalId = setInterval(() => {
      this.processTick().catch(() => {});
    }, this.tickIntervalMs);

    if (this.intervalId && typeof this.intervalId.unref === 'function') {
      this.intervalId.unref();
    }
  }

  /**
   * Stop the periodic background scheduler.
   */
  stop() {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
    this.isRunning = false;
  }
}

const schedulerInstance = new DailyReportScheduler();

module.exports = schedulerInstance;
