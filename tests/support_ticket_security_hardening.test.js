/**
 * Regression Test Suite: Support Ticket Security Hardening (Migration 009)
 *
 * Verifies:
 *  1. Already-applied migration scripts/007_customer_support_tickets_schema.sql is preserved unmodified.
 *  2. Forward-only migration scripts/009_support_ticket_security_hardening.sql enforces:
 *     - Fail-closed JWT identity authorization (auth.role(), auth.uid(), auth.jwt() ->> 'email')
 *     - Supplied email matching authenticated JWT email AND auth.users.email
 *     - Full HTML escaping (&, <, >, ", ') for email, subject, ticket code, and body in support_email_outbox.body_html
 *     - Strict input validation, length limits, CRLF/control-char rejection, enum allowlists, JSONB size caps
 *     - Exact function signatures, SECURITY DEFINER, search_path, and role grants preserved
 *  3. Real PostgreSQL 16 execution tests (using an isolated ephemeral Unix-socket cluster in /tmp)
 *     verifying mismatched identity, malicious HTML/XSS, invalid inputs, and valid submissions end-to-end.
 */

const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT_DIR = path.join(__dirname, '..');
const MIGRATION_007_PATH = path.join(ROOT_DIR, 'scripts', '007_customer_support_tickets_schema.sql');
const MIGRATION_009_PATH = path.join(ROOT_DIR, 'scripts', '009_support_ticket_security_hardening.sql');

const migration007Sql = fs.readFileSync(MIGRATION_007_PATH, 'utf8');
const migration009Sql = fs.readFileSync(MIGRATION_009_PATH, 'utf8');

function findPgBinDir() {
  const candidates = [
    '/opt/homebrew/opt/postgresql@16/bin',
    '/usr/local/opt/postgresql@16/bin',
    '/usr/lib/postgresql/16/bin',
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin'
  ];
  for (const dir of candidates) {
    if (
      fs.existsSync(path.join(dir, 'initdb')) &&
      fs.existsSync(path.join(dir, 'pg_ctl')) &&
      fs.existsSync(path.join(dir, 'psql'))
    ) {
      return dir;
    }
  }
  return null;
}

describe('Phase 1 — Support Ticket Security Hardening (Migration 009)', () => {
  describe('1. Static Migration, Contract & Non-Modification Invariants', () => {
    test('Migration 007 exists and was not modified in working tree', () => {
      assert.ok(migration007Sql.length > 10000, 'Migration 007 should remain intact');
      const diff = execFileSync('git', ['diff', '--', 'scripts/007_customer_support_tickets_schema.sql'], {
        cwd: ROOT_DIR,
        encoding: 'utf8'
      });
      assert.strictEqual(diff.trim(), '', 'Already-applied Migration 007 must NOT be modified');
    });

    test('Migration 009 is forward-only, transaction-wrapped, and defines escape_html_text in safe order (& first)', () => {
      assert.ok(migration009Sql.includes('BEGIN;'), 'Migration 009 must start a transaction');
      assert.ok(migration009Sql.includes('COMMIT;'), 'Migration 009 must commit the transaction');
      assert.ok(
        migration009Sql.includes('CREATE OR REPLACE FUNCTION public.escape_html_text(p_input TEXT)'),
        'Migration 009 must define public.escape_html_text'
      );
      const ampIdx = migration009Sql.indexOf("'&', '&amp;'");
      const ltIdx = migration009Sql.indexOf("'<', '&lt;'");
      const gtIdx = migration009Sql.indexOf("'>', '&gt;'");
      const quotIdx = migration009Sql.indexOf("'\"', '&quot;'");
      const aposIdx = migration009Sql.indexOf("''''', '&#39;'") !== -1
        ? migration009Sql.indexOf("''''', '&#39;'")
        : migration009Sql.indexOf("'''', '&#39;'");
      assert.ok(ampIdx > 0 && ltIdx > ampIdx && gtIdx > ltIdx && quotIdx > gtIdx && aposIdx > quotIdx,
        'escape_html_text must replace & first, followed by <, >, ", and single quote');
      assert.ok(migration009Sql.includes("auth.jwt() ->> 'email'"), 'Must verify authenticated JWT email claim');
      assert.ok(migration009Sql.includes('SET search_path = pg_catalog, public'), 'Must enforce fixed search_path');
    });

    test('Migration 009 enforces fail-closed JWT checks, auth.users cross-check, input bounds, and outbox escaping in both RPCs', () => {
      assert.ok(migration009Sql.includes("v_caller_role = 'authenticated'"), 'Must explicitly branch on authenticated role');
      assert.ok(migration009Sql.includes("v_caller_role = 'service_role'"), 'Must explicitly branch on service_role');
      assert.ok(migration009Sql.includes('Authentication required: unauthorized caller role'), 'Must fail closed on unknown roles');
      assert.ok(migration009Sql.includes('Caller email mismatch: supplied email does not match authenticated JWT identity'));
      assert.ok(migration009Sql.includes('FROM auth.users u'), 'Must cross-check auth.users');
      assert.ok(migration009Sql.includes('public.escape_html_text(v_effective_email)'), 'Must escape email in outbox HTML');
      assert.ok(migration009Sql.includes('public.escape_html_text(v_subject)'), 'Must escape subject in outbox HTML');
      assert.ok(migration009Sql.includes('public.escape_html_text(v_body)'), 'Must escape body in outbox HTML');
      assert.ok(migration009Sql.includes('public.escape_html_text(v_sender_email)'), 'Must escape follow-up sender email in outbox HTML');
      assert.ok(migration009Sql.includes('octet_length(v_metadata::text) > 8192'), 'Must cap metadata size');
      assert.ok(migration009Sql.includes("length(v_subject) > 200"), 'Must enforce 200-char subject limit');
      assert.ok(migration009Sql.includes("p_subject ~ '[[:cntrl:]]'"), 'Must reject CR/LF/control chars in subject');
      assert.ok(migration009Sql.includes('IS DISTINCT FROM v_request_hash'), 'Must handle NULL-safe hash comparison');
    });

    test('Migration 009 preserves exact signatures, fail-closed 007 prerequisite guard, and strict grants', () => {
      assert.ok(
        migration009Sql.includes('PREFLIGHT ABORT: Migration 007 prerequisite table(s) missing'),
        'Migration 009 must fail closed when Migration 007 tables are absent'
      );
      assert.ok(
        migration009Sql.includes(
          'REVOKE ALL ON FUNCTION public.create_support_ticket_atomic(UUID, VARCHAR, VARCHAR, TEXT, VARCHAR, VARCHAR, VARCHAR, VARCHAR, JSONB) FROM PUBLIC, anon;'
        )
      );
      assert.ok(
        migration009Sql.includes(
          'GRANT EXECUTE ON FUNCTION public.create_support_ticket_atomic(UUID, VARCHAR, VARCHAR, TEXT, VARCHAR, VARCHAR, VARCHAR, VARCHAR, JSONB) TO authenticated, service_role;'
        )
      );
      assert.ok(
        migration009Sql.includes(
          'REVOKE ALL ON FUNCTION public.add_support_ticket_message_atomic(UUID, UUID, TEXT, VARCHAR, VARCHAR, VARCHAR, JSONB) FROM PUBLIC, anon;'
        )
      );
      assert.ok(
        migration009Sql.includes(
          'GRANT EXECUTE ON FUNCTION public.add_support_ticket_message_atomic(UUID, UUID, TEXT, VARCHAR, VARCHAR, VARCHAR, JSONB) TO authenticated, service_role;'
        )
      );
    });
  });

  describe('2. Live PostgreSQL 16 Integration Tests (Isolated Ephemeral Cluster)', () => {
    const pgBin = findPgBinDir();
    let tmpDir = null;
    let dataDir = null;
    let sockDir = null;
    let pgStarted = false;
    let pgUnavailableReason = pgBin ? null : 'Local PostgreSQL binary not installed';

    const ALICE_ID = '11111111-1111-4111-8111-111111111111';
    const ALICE_EMAIL = 'alice@example.com';
    const BOB_ID = '22222222-2222-4222-8222-222222222222';
    const BOB_EMAIL = 'bob@example.com';
    const SPECIAL_ID = '33333333-3333-4333-8333-333333333333';
    const SPECIAL_EMAIL = "o'connor+a&b@example.com";

    function runPsql(sql, { expectError = false } = {}) {
      const args = [
        '-h', sockDir,
        '-d', 'postgres',
        '-v', 'ON_ERROR_STOP=1',
        '-X', '-q', '-t', '-A',
        '-c', sql
      ];
      try {
        const stdout = execFileSync(path.join(pgBin, 'psql'), args, {
          encoding: 'utf8',
          stdio: ['pipe', 'pipe', 'pipe']
        });
        if (expectError) {
          assert.fail(`Expected PostgreSQL error, but query succeeded with: ${stdout}`);
        }
        return stdout.trim();
      } catch (err) {
        if (!expectError) {
          throw new Error(`PostgreSQL query failed:\n${err.stderr || err.message}\nSQL:\n${sql}`);
        }
        return String(err.stderr || err.message);
      }
    }

    function runPsqlFile(filePath) {
      execFileSync(
        path.join(pgBin, 'psql'),
        ['-h', sockDir, '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-X', '-q', '-f', filePath],
        { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }
      );
    }

    function asJwt(claims, roleName, innerSql) {
      const claimsLiteral = JSON.stringify(claims).replace(/'/g, "''");
      return `
        BEGIN;
        SET LOCAL ROLE ${roleName};
        SELECT set_config('request.jwt.claims', '${claimsLiteral}', true);
        ${innerSql}
        COMMIT;
      `;
    }

    before(() => {
      if (!pgBin) {
        return;
      }
      try {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taskly_pg009_'));
        dataDir = path.join(tmpDir, 'data');
        sockDir = path.join(tmpDir, 'sock');
        fs.mkdirSync(sockDir, { recursive: true });

        execFileSync(
          path.join(pgBin, 'initdb'),
          ['-D', dataDir, '--encoding=UTF8', '--locale=C', '--auth=trust', '--no-instructions'],
          { stdio: ['pipe', 'pipe', 'pipe'] }
        );

        execFileSync(
          path.join(pgBin, 'pg_ctl'),
          [
            '-D', dataDir,
            '-l', path.join(tmpDir, 'pg.log'),
            '-o', `-c listen_addresses='' -k ${sockDir}`,
            'start'
          ],
          { stdio: ['pipe', 'pipe', 'pipe'] }
        );
        pgStarted = true;
      } catch (err) {
        const msg = String(err.stderr || err.message || '');
        if (/Operation not permitted|shmget/i.test(msg)) {
          pgUnavailableReason = 'PostgreSQL SysV shared memory blocked in sandboxed test runner';
          return;
        }
        throw err;
      }

      // Bootstrap Supabase-compatible auth schema and roles
      runPsql(`
        CREATE ROLE anon NOLOGIN;
        CREATE ROLE authenticated NOLOGIN;
        CREATE ROLE service_role NOLOGIN BYPASSRLS;

        CREATE SCHEMA auth;
        GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;

        CREATE TABLE auth.users (
          id UUID PRIMARY KEY,
          email VARCHAR(255)
        );

        CREATE OR REPLACE FUNCTION auth.jwt()
        RETURNS JSONB
        LANGUAGE sql
        STABLE
        AS $$
          SELECT NULLIF(current_setting('request.jwt.claims', true), '')::jsonb;
        $$;

        CREATE OR REPLACE FUNCTION auth.uid()
        RETURNS UUID
        LANGUAGE sql
        STABLE
        AS $$
          SELECT NULLIF(auth.jwt() ->> 'sub', '')::uuid;
        $$;

        CREATE OR REPLACE FUNCTION auth.role()
        RETURNS TEXT
        LANGUAGE sql
        STABLE
        AS $$
          SELECT COALESCE(auth.jwt() ->> 'role', current_user);
        $$;

        GRANT EXECUTE ON FUNCTION auth.jwt() TO anon, authenticated, service_role;
        GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated, service_role;
        GRANT EXECUTE ON FUNCTION auth.role() TO anon, authenticated, service_role;

        INSERT INTO auth.users (id, email) VALUES
          ('${ALICE_ID}', '${ALICE_EMAIL}'),
          ('${BOB_ID}', '${BOB_EMAIL}'),
          ('${SPECIAL_ID}', '${SPECIAL_EMAIL.replace(/'/g, "''")}');
      `);

      // Apply Migration 007 then forward-only Migration 009 (twice to verify idempotency)
      runPsqlFile(MIGRATION_007_PATH);
      runPsqlFile(MIGRATION_009_PATH);
      runPsqlFile(MIGRATION_009_PATH);
    });

    after(() => {
      if (pgStarted && pgBin && dataDir) {
        try {
          execFileSync(path.join(pgBin, 'pg_ctl'), ['-D', dataDir, '-m', 'immediate', 'stop'], {
            stdio: ['pipe', 'pipe', 'pipe']
          });
        } catch (_) {}
      }
      if (tmpDir && fs.existsSync(tmpDir)) {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    test('PostgreSQL 16 local test cluster is running and migrations 007 + 009 applied cleanly', (t) => {
      if (!pgStarted) {
        t.skip(pgUnavailableReason || 'Local PostgreSQL cluster unavailable');
        return;
      }
      assert.strictEqual(pgStarted, true, 'Ephemeral PostgreSQL 16 cluster must start');
      const escaped = runPsql(`SELECT public.escape_html_text('& < > " ''');`);
      assert.strictEqual(escaped, '&amp; &lt; &gt; &quot; &#39;');
    });

    test('Rejects mismatched auth.uid() vs p_user_id (user ID spoofing)', (t) => {
      if (!pgStarted) return t.skip('PostgreSQL unavailable');
      const err = runPsql(
        asJwt(
          { role: 'authenticated', sub: ALICE_ID, email: ALICE_EMAIL },
          'authenticated',
          `SELECT public.create_support_ticket_atomic('${BOB_ID}', '${BOB_EMAIL}', 'Spoof UID', 'Body');`
        ),
        { expectError: true }
      );
      assert.match(err, /Caller identity mismatch/i);
    });

    test('Rejects mismatched JWT email vs supplied p_user_email (email spoofing by authenticated user)', (t) => {
      if (!pgStarted) return t.skip('PostgreSQL unavailable');
      const err = runPsql(
        asJwt(
          { role: 'authenticated', sub: ALICE_ID, email: ALICE_EMAIL },
          'authenticated',
          `SELECT public.create_support_ticket_atomic('${ALICE_ID}', 'ceo@company.com', 'Spoof Email', 'Body');`
        ),
        { expectError: true }
      );
      assert.match(err, /Caller email mismatch/i);
    });

    test('Rejects authenticated caller with missing JWT email claim (fail-closed)', (t) => {
      if (!pgStarted) return t.skip('PostgreSQL unavailable');
      const err = runPsql(
        asJwt(
          { role: 'authenticated', sub: ALICE_ID },
          'authenticated',
          `SELECT public.create_support_ticket_atomic('${ALICE_ID}', '${ALICE_EMAIL}', 'No JWT email', 'Body');`
        ),
        { expectError: true }
      );
      assert.match(err, /missing JWT email claim/i);
    });

    test('Rejects authenticated caller with missing JWT sub/uid claim (fail-closed)', (t) => {
      if (!pgStarted) return t.skip('PostgreSQL unavailable');
      const err = runPsql(
        asJwt(
          { role: 'authenticated', email: ALICE_EMAIL },
          'authenticated',
          `SELECT public.create_support_ticket_atomic('${ALICE_ID}', '${ALICE_EMAIL}', 'No JWT uid', 'Body');`
        ),
        { expectError: true }
      );
      assert.match(err, /missing JWT subject claim/i);
    });

    test('Rejects anon caller invoking create_support_ticket_atomic', (t) => {
      if (!pgStarted) return t.skip('PostgreSQL unavailable');
      const err = runPsql(
        asJwt(
          { role: 'anon' },
          'anon',
          `SELECT public.create_support_ticket_atomic('${ALICE_ID}', '${ALICE_EMAIL}', 'Anon attempt', 'Body');`
        ),
        { expectError: true }
      );
      assert.match(err, /permission denied/i);
    });

    test('Rejects service_role email mismatch against auth.users.email', (t) => {
      if (!pgStarted) return t.skip('PostgreSQL unavailable');
      const err = runPsql(
        asJwt(
          { role: 'service_role' },
          'service_role',
          `SELECT public.create_support_ticket_atomic('${ALICE_ID}', 'wrong@example.com', 'Service spoof', 'Body');`
        ),
        { expectError: true }
      );
      assert.match(err, /does not match account email/i);
    });

    test('Escapes malicious HTML/XSS in subject, email, and body inside support_email_outbox.body_html', (t) => {
      if (!pgStarted) return t.skip('PostgreSQL unavailable');
      const xssSubject = `<script>alert("xss")</script><img src=x onerror='steal()'> & test`;
      const xssBody = `Hello <b onmouseover="evil()">world</b> & 'quotes'\nSecond line <iframe src="javascript:alert(1)">`;
      const sqlSubject = xssSubject.replace(/'/g, "''");
      const sqlBody = xssBody.replace(/'/g, "''");
      const sqlEmail = SPECIAL_EMAIL.replace(/'/g, "''");

      const out = runPsql(
        asJwt(
          { role: 'authenticated', sub: SPECIAL_ID, email: SPECIAL_EMAIL },
          'authenticated',
          `SELECT public.create_support_ticket_atomic(
            '${SPECIAL_ID}',
            '${sqlEmail}',
            '${sqlSubject}',
            '${sqlBody}',
            'high',
            'bug'
          );`
        )
      );
      const res = JSON.parse(out.split('\n').pop());
      assert.strictEqual(res.success, true);
      assert.strictEqual(res.ticket.user_email, SPECIAL_EMAIL);

      const bodyHtml = runPsql(
        `SELECT body_html FROM public.support_email_outbox WHERE ticket_id = '${res.ticket.id}';`
      );
      // Verify NO unescaped dangerous HTML tags or attributes exist
      assert.ok(!bodyHtml.includes('<script>'), 'Raw <script> tag must never appear in body_html');
      assert.ok(!bodyHtml.includes('<img '), 'Raw <img> tag must never appear in body_html');
      assert.ok(!bodyHtml.includes('<iframe'), 'Raw <iframe> tag must never appear in body_html');
      assert.ok(!bodyHtml.includes('<b onmouseover='), 'Raw event-handler HTML tag must never appear in body_html');

      // Verify full escaping of email (&, '), subject (<, >, ", ', &), and body
      assert.ok(bodyHtml.includes('o&#39;connor+a&amp;b@example.com'), 'Email special chars must be HTML-escaped');
      assert.ok(
        bodyHtml.includes('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;&lt;img src=x onerror=&#39;steal()&#39;&gt; &amp; test'),
        'Subject must be completely HTML-escaped'
      );
      assert.ok(
        bodyHtml.includes('&lt;b onmouseover=&quot;evil()&quot;&gt;world&lt;/b&gt; &amp; &#39;quotes&#39;<br/>Second line &lt;iframe'),
        'Body must be HTML-escaped with safe line breaks'
      );
    });

    test('Rejects invalid inputs: CRLF header injection, oversized subject/body, invalid enums, bad metadata, bad idempotency', (t) => {
      if (!pgStarted) return t.skip('PostgreSQL unavailable');
      const claims = { role: 'authenticated', sub: ALICE_ID, email: ALICE_EMAIL };

      // 1. CRLF injection in subject
      let err = runPsql(
        asJwt(
          claims,
          'authenticated',
          `SELECT public.create_support_ticket_atomic('${ALICE_ID}', '${ALICE_EMAIL}', E'Help\\r\\nBcc: evil@attacker.com', 'Valid body');`
        ),
        { expectError: true }
      );
      assert.match(err, /control characters or line breaks/i);

      // 2. Empty/whitespace subject
      err = runPsql(
        asJwt(
          claims,
          'authenticated',
          `SELECT public.create_support_ticket_atomic('${ALICE_ID}', '${ALICE_EMAIL}', '   ', 'Valid body');`
        ),
        { expectError: true }
      );
      assert.match(err, /Subject must be between 1 and 200 characters/i);

      // 3. Oversized subject (> 200 chars)
      err = runPsql(
        asJwt(
          claims,
          'authenticated',
          `SELECT public.create_support_ticket_atomic('${ALICE_ID}', '${ALICE_EMAIL}', repeat('a', 201), 'Valid body');`
        ),
        { expectError: true }
      );
      assert.match(err, /Subject must be between 1 and 200 characters/i);

      // 4. Oversized body (> 10000 chars)
      err = runPsql(
        asJwt(
          claims,
          'authenticated',
          `SELECT public.create_support_ticket_atomic('${ALICE_ID}', '${ALICE_EMAIL}', 'Valid', repeat('b', 10001));`
        ),
        { expectError: true }
      );
      assert.match(err, /must not exceed 10000 characters/i);

      // 5. Invalid priority
      err = runPsql(
        asJwt(
          claims,
          'authenticated',
          `SELECT public.create_support_ticket_atomic('${ALICE_ID}', '${ALICE_EMAIL}', 'Valid', 'Body', 'critical');`
        ),
        { expectError: true }
      );
      assert.match(err, /Invalid priority value/i);

      // 6. Invalid category
      err = runPsql(
        asJwt(
          claims,
          'authenticated',
          `SELECT public.create_support_ticket_atomic('${ALICE_ID}', '${ALICE_EMAIL}', 'Valid', 'Body', 'normal', 'admin_hack');`
        ),
        { expectError: true }
      );
      assert.match(err, /Invalid category value/i);

      // 7. Non-object metadata
      err = runPsql(
        asJwt(
          claims,
          'authenticated',
          `SELECT public.create_support_ticket_atomic('${ALICE_ID}', '${ALICE_EMAIL}', 'Valid', 'Body', 'normal', 'general', NULL, NULL, '["array"]'::jsonb);`
        ),
        { expectError: true }
      );
      assert.match(err, /Metadata must be a JSON object/i);

      // 8. Oversized metadata (> 8192 bytes)
      err = runPsql(
        asJwt(
          claims,
          'authenticated',
          `SELECT public.create_support_ticket_atomic('${ALICE_ID}', '${ALICE_EMAIL}', 'Valid', 'Body', 'normal', 'general', NULL, NULL, jsonb_build_object('blob', repeat('x', 9000)));`
        ),
        { expectError: true }
      );
      assert.match(err, /Metadata exceeds maximum allowed size/i);

      // 9. Idempotency key without request_hash
      err = runPsql(
        asJwt(
          claims,
          'authenticated',
          `SELECT public.create_support_ticket_atomic('${ALICE_ID}', '${ALICE_EMAIL}', 'Valid', 'Body', 'normal', 'general', 'idem-key-1', NULL);`
        ),
        { expectError: true }
      );
      assert.match(err, /Request hash.*required/i);
    });

    test('Valid submission with max-length 200-char subject, case-normalized email, idempotency replay, and follow-up message HTML escaping', (t) => {
      if (!pgStarted) return t.skip('PostgreSQL unavailable');
      const aliceClaims = { role: 'authenticated', sub: ALICE_ID, email: ALICE_EMAIL };

      const maxSubject = 'S'.repeat(200);
      const createOut = runPsql(
        asJwt(
          aliceClaims,
          'authenticated',
          `SELECT public.create_support_ticket_atomic(
            '${ALICE_ID}',
            '  ALICE@Example.COM  ',
            '${maxSubject}',
            'Need help syncing calendar tasks.',
            'urgent',
            'account',
            'idem-valid-001',
            'hash-abc-123',
            '{"platform":"android","build":22}'::jsonb
          );`
        )
      );
      const created = JSON.parse(createOut.split('\n').pop());
      assert.strictEqual(created.success, true);
      assert.strictEqual(created.is_replay, false);
      assert.strictEqual(created.ticket.user_id, ALICE_ID);
      assert.strictEqual(created.ticket.user_email, ALICE_EMAIL);
      assert.strictEqual(created.ticket.priority, 'urgent');
      assert.strictEqual(created.ticket.category, 'account');

      // Outbox subject fits comfortably within VARCHAR(255)
      const outboxSubject = runPsql(
        `SELECT subject FROM public.support_email_outbox WHERE ticket_id = '${created.ticket.id}';`
      );
      assert.ok(outboxSubject.length <= 255, 'Outbox subject must never overflow VARCHAR(255)');

      // Idempotent replay with same hash returns existing ticket
      const replayOut = runPsql(
        asJwt(
          aliceClaims,
          'authenticated',
          `SELECT public.create_support_ticket_atomic(
            '${ALICE_ID}',
            '${ALICE_EMAIL}',
            '${maxSubject}',
            'Need help syncing calendar tasks.',
            'urgent',
            'account',
            'idem-valid-001',
            'hash-abc-123'
          );`
        )
      );
      const replayed = JSON.parse(replayOut.split('\n').pop());
      assert.strictEqual(replayed.success, true);
      assert.strictEqual(replayed.is_replay, true);
      assert.strictEqual(replayed.ticket.id, created.ticket.id);

      // Idempotency key reuse with different hash returns IDEMPOTENCY_MISMATCH
      const mismatchOut = runPsql(
        asJwt(
          aliceClaims,
          'authenticated',
          `SELECT public.create_support_ticket_atomic(
            '${ALICE_ID}',
            '${ALICE_EMAIL}',
            'Different subject',
            'Different body',
            'normal',
            'general',
            'idem-valid-001',
            'hash-different-999'
          );`
        )
      );
      const mismatch = JSON.parse(mismatchOut.split('\n').pop());
      assert.strictEqual(mismatch.success, false);
      assert.strictEqual(mismatch.error_code, 'IDEMPOTENCY_MISMATCH');

      // Follow-up message: Bob attempting to post to Alice's ticket as Bob gets ACCESS_DENIED
      const bobDeniedOut = runPsql(
        asJwt(
          { role: 'authenticated', sub: BOB_ID, email: BOB_EMAIL },
          'authenticated',
          `SELECT public.add_support_ticket_message_atomic('${created.ticket.id}', '${BOB_ID}', 'Unauthorized reply');`
        )
      );
      const bobDenied = JSON.parse(bobDeniedOut.split('\n').pop());
      assert.strictEqual(bobDenied.success, false);
      assert.strictEqual(bobDenied.error_code, 'ACCESS_DENIED');

      // Follow-up message: Bob spoofing Alice's p_user_id is rejected by JWT check
      const bobSpoofErr = runPsql(
        asJwt(
          { role: 'authenticated', sub: BOB_ID, email: BOB_EMAIL },
          'authenticated',
          `SELECT public.add_support_ticket_message_atomic('${created.ticket.id}', '${ALICE_ID}', 'Spoofed reply');`
        ),
        { expectError: true }
      );
      assert.match(bobSpoofErr, /Caller identity mismatch/i);

      // Follow-up message: Valid Alice message with HTML payload gets escaped in outbox
      const followUpOut = runPsql(
        asJwt(
          aliceClaims,
          'authenticated',
          `SELECT public.add_support_ticket_message_atomic(
            '${created.ticket.id}',
            '${ALICE_ID}',
            '<svg onload="alert(1)"> & ''more'''
          );`
        )
      );
      const followUp = JSON.parse(followUpOut.split('\n').pop());
      assert.strictEqual(followUp.success, true);

      const followUpHtml = runPsql(
        `SELECT body_html FROM public.support_email_outbox WHERE deduplication_key = 'message-created-${followUp.message.id}';`
      );
      assert.ok(!followUpHtml.includes('<svg'), 'Follow-up raw <svg> must be escaped');
      assert.ok(followUpHtml.includes('&lt;svg onload=&quot;alert(1)&quot;&gt; &amp; &#39;more&#39;'));
    });
  });
});
