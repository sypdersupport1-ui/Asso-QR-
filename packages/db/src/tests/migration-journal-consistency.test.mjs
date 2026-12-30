/**
 * packages/db/src/tests/migration-journal-consistency.test.mjs
 *
 * Automated guard verifying packages/db/migrations/*.sql stays strictly synchronized
 * with packages/db/migrations/meta/_journal.json.
 * Authority: P0-01 (20 December 2026 audit remediation)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const migrationsDir = path.resolve('packages/db/migrations');
const journalPath = path.join(migrationsDir, 'meta', '_journal.json');

test('Migration journal consistency: all SQL files and _journal.json entries match strictly', () => {
  const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8'));
  assert.equal(journal.dialect, 'postgresql', 'Journal dialect must be postgresql');
  assert.ok(Array.isArray(journal.entries) && journal.entries.length > 0, 'Journal entries must be non-empty');

  const sqlFiles = fs
    .readdirSync(migrationsDir)
    .filter((file) => file.endsWith('.sql'))
    .sort();

  const seenIdx = new Set();
  const seenTag = new Set();
  const seenWhen = new Set();
  let prevWhen = -Infinity;

  const journalSqlFiles = [];

  for (let i = 0; i < journal.entries.length; i++) {
    const entry = journal.entries[i];

    assert.equal(entry.idx, i, `Expected sequential idx ${i}, found ${entry.idx} (${entry.tag})`);
    assert.equal(seenIdx.has(entry.idx), false, `Duplicate idx ${entry.idx} in _journal.json`);
    assert.equal(seenTag.has(entry.tag), false, `Duplicate tag "${entry.tag}" in _journal.json`);
    assert.equal(seenWhen.has(entry.when), false, `Duplicate timestamp ${entry.when} in _journal.json`);
    assert.ok(
      typeof entry.when === 'number' && entry.when > prevWhen,
      `Timestamp for "${entry.tag}" (${entry.when}) must be strictly greater than previous (${prevWhen})`,
    );

    const prefixMatch = String(entry.tag).match(/^(\d{4})_/);
    assert.ok(prefixMatch, `Tag "${entry.tag}" must start with a 4-digit numeric prefix`);
    assert.equal(
      Number(prefixMatch[1]),
      entry.idx,
      `Tag prefix "${prefixMatch[1]}" must match idx ${entry.idx} for "${entry.tag}"`,
    );

    const sqlFile = `${entry.tag}.sql`;
    assert.ok(
      fs.existsSync(path.join(migrationsDir, sqlFile)),
      `Journal entry "${entry.tag}" references missing file ${sqlFile}`,
    );

    seenIdx.add(entry.idx);
    seenTag.add(entry.tag);
    seenWhen.add(entry.when);
    prevWhen = entry.when;
    journalSqlFiles.push(sqlFile);
  }

  const missingFromJournal = sqlFiles.filter((file) => !journalSqlFiles.includes(file));
  assert.deepEqual(
    missingFromJournal,
    [],
    `SQL migration files missing from _journal.json: ${missingFromJournal.join(', ')}`,
  );

  const extraInJournal = journalSqlFiles.filter((file) => !sqlFiles.includes(file));
  assert.deepEqual(
    extraInJournal,
    [],
    `Journal entries without matching SQL file: ${extraInJournal.join(', ')}`,
  );
});

test('Migration 0027, 0028, 0029, 0030, and 0031 are registered in _journal.json at expected indices', () => {
  const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8'));
  const entry27 = journal.entries.find((e) => e.tag === '0027_guest_session_lookup_policy');
  assert.ok(entry27, '0027_guest_session_lookup_policy must be registered in _journal.json');
  assert.equal(entry27.idx, 27);
  assert.equal(entry27.version, '7');
  assert.equal(entry27.breakpoints, true);

  const entry28 = journal.entries.find((e) => e.tag === '0028_staff_session_cookie_bridge');
  assert.ok(entry28, '0028_staff_session_cookie_bridge must be registered in _journal.json');
  assert.equal(entry28.idx, 28);
  assert.equal(entry28.version, '7');
  assert.equal(entry28.breakpoints, true);

  const entry29 = journal.entries.find((e) => e.tag === '0029_finance_rbac_permissions_seed');
  assert.ok(entry29, '0029_finance_rbac_permissions_seed must be registered in _journal.json');
  assert.equal(entry29.idx, 29);
  assert.equal(entry29.version, '7');
  assert.equal(entry29.breakpoints, true);

  const entry30 = journal.entries.find((e) => e.tag === '0030_menu_modifiers');
  assert.ok(entry30, '0030_menu_modifiers must be registered in _journal.json');
  assert.equal(entry30.idx, 30);
  assert.equal(entry30.version, '7');
  assert.equal(entry30.breakpoints, true);

  const entry31 = journal.entries.find((e) => e.tag === '0031_cinema_universal_qr');
  assert.ok(entry31, '0031_cinema_universal_qr must be registered in _journal.json');
  assert.equal(entry31.idx, 31);
  assert.equal(entry31.version, '7');
  assert.equal(entry31.breakpoints, true);

  const entry32 = journal.entries.find((e) => e.tag === '0032_cinema_outlet_update_grant');
  assert.ok(entry32, '0032_cinema_outlet_update_grant must be registered in _journal.json');
  assert.equal(entry32.idx, 32);
  assert.equal(entry32.version, '7');
  assert.equal(entry32.breakpoints, true);

  const entry33 = journal.entries.find((e) => e.tag === '0033_cinema_seat_delivery_metadata');
  assert.ok(entry33, '0033_cinema_seat_delivery_metadata must be registered in _journal.json');
  assert.equal(entry33.idx, 33);
  assert.equal(entry33.version, '7');
  assert.equal(entry33.breakpoints, true);

  const entry34 = journal.entries.find((e) => e.tag === '0034_cinema_delivery_staff_assignment');
  assert.ok(entry34, '0034_cinema_delivery_staff_assignment must be registered in _journal.json');
  assert.equal(entry34.idx, 34);
  assert.equal(entry34.version, '7');
  assert.equal(entry34.breakpoints, true);

  const entry35 = journal.entries.find((e) => e.tag === '0035_cinema_delivery_acceptance_state');
  assert.ok(entry35, '0035_cinema_delivery_acceptance_state must be registered in _journal.json');
  assert.equal(entry35.idx, 35);
  assert.equal(entry35.version, '7');
  assert.equal(entry35.breakpoints, true);

  const entry36 = journal.entries.find((e) => e.tag === '0036_order_events');
  assert.ok(entry36, '0036_order_events must be registered in _journal.json');
  assert.equal(entry36.idx, 36);
  assert.equal(entry36.version, '7');
  assert.equal(entry36.breakpoints, true);
  assert.equal(journal.entries[journal.entries.length - 1].idx, 36);
});
