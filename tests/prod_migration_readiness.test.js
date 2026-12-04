const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT_DIR = path.resolve(__dirname, '..');

function stripSqlComments(sql) {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/--[^\r\n]*/g, '');
}

describe('Production Migration 010, 011, 012 Preparation & Staging Guard Separation', () => {
  test('Staging migrations 010, 011, and 012 remain strictly locked to staging ref dhuxdiqtxdogsmdbgpzd and reject production', () => {
    for (const file of [
      'scripts/010_smart_lists_adapter_columns.sql',
      'scripts/011_todo_backup_completed_at.sql',
      'scripts/012_todo_tombstones.sql'
    ]) {
      const sql = stripSqlComments(fs.readFileSync(path.join(ROOT_DIR, file), 'utf8'));
      assert.match(sql, /SET LOCAL taskly\.target_project_ref = 'dhuxdiqtxdogsmdbgpzd';/, `${file} must keep staging target assertion`);
      assert.match(sql, /c_forbidden_prod_ref CONSTANT TEXT := 'liucmamlownxfshnaxtc';/, `${file} must reject production ref`);
    }
  });

  test('Production-authorized migrations prod_010, prod_011, and prod_012 lock to liucmamlownxfshnaxtc and reject staging refs', () => {
    const pairs = [
      {
        staging: 'scripts/010_smart_lists_adapter_columns.sql',
        prod: 'scripts/prod_010_smart_lists_adapter_columns.sql',
        splitMarker: '-- 0B. Fail-Closed Prerequisite Guard'
      },
      {
        staging: 'scripts/011_todo_backup_completed_at.sql',
        prod: 'scripts/prod_011_todo_backup_completed_at.sql',
        splitMarker: '-- 0B. Fail-Closed Prerequisite Verification'
      },
      {
        staging: 'scripts/012_todo_tombstones.sql',
        prod: 'scripts/prod_012_todo_tombstones.sql',
        splitMarker: '-- 1. Create composite-keyed user-scoped tombstones table'
      }
    ];

    for (const { staging, prod, splitMarker } of pairs) {
      const prodRaw = fs.readFileSync(path.join(ROOT_DIR, prod), 'utf8');
      const stagingRaw = fs.readFileSync(path.join(ROOT_DIR, staging), 'utf8');

      const prodSql = stripSqlComments(prodRaw);
      assert.match(prodSql, /SET LOCAL taskly\.target_project_ref = 'liucmamlownxfshnaxtc';/, `${prod} must set production project assertion`);
      assert.match(prodSql, /c_expected_ref CONSTANT TEXT := 'liucmamlownxfshnaxtc';/, `${prod} must lock expected ref to liucmamlownxfshnaxtc`);
      assert.match(prodSql, /c_forbidden_staging_ref CONSTANT TEXT := 'dhuxdiqtxdogsmdbgpzd';/, `${prod} must reject staging ref`);
      assert.match(prodSql, /c_forbidden_legacy_ref CONSTANT TEXT := 'mbmqybxwibvqzomssopw';/, `${prod} must reject legacy staging ref`);
      assert.match(prodSql, /NOTIFY pgrst, 'reload schema';/, `${prod} must reload PostgREST schema`);
      assert.match(prodSql, /COMMIT;/, `${prod} must commit inside explicit transaction`);

      const sIdx = stagingRaw.indexOf(splitMarker);
      const pIdx = prodRaw.indexOf(splitMarker);
      assert.ok(sIdx > 0 && pIdx > 0, `Both ${staging} and ${prod} must contain ${splitMarker}`);
      assert.strictEqual(
        prodRaw.slice(pIdx),
        stagingRaw.slice(sIdx),
        `${prod} must preserve all schema, RLS, ACL, FK, index, and RPC safeguards identically`
      );
    }
  });

  test('Read-only diagnostic script scripts/prod_010_011_012_read_only_check.sql contains zero DDL/DML statements', () => {
    const raw = fs.readFileSync(path.join(ROOT_DIR, 'scripts', 'prod_010_011_012_read_only_check.sql'), 'utf8');
    const noComments = stripSqlComments(raw);
    assert.ok(noComments.includes('completed_at'));
    assert.ok(noComments.includes('todo_tombstones'));
    assert.ok(noComments.includes('delete_todo_with_tombstone'));
    assert.ok(!/\b(CREATE|ALTER|DROP|INSERT|UPDATE|DELETE|GRANT|REVOKE|TRUNCATE|NOTIFY|SET\s+LOCAL)\b/i.test(noComments),
      'Read-only production diagnostic script must contain zero DDL/DML/privilege statements');
  });
});
