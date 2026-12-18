// One-off job: moves documents that are ALREADY inside MySQL as base64 text onto
// disk (see fileStore.js) and shortens the database rows. Resumable, batch-wise.
import fs from 'fs';
import path from 'path';
import pool from '../config/db.js';
import TABLES from './tables.js';
import { externalize, storageInfo, checkStoredFile, STORAGE_DIR, ENABLED } from './fileStore.js';

const q = (id) => `\`${id}\``;
const HAS_B64 = (c) => `INSTR(CAST(${q(c)} AS CHAR), ';base64,') > 0`;
const BIG_SKIPPED_CHARS = 100000; // an unmovable row bigger than this blocks "readyToOptimize"

/* ------------------------------------------------------------------ helpers */

async function allTextColumns() {
  const [cols] = await pool.query(
    `SELECT TABLE_NAME AS t, COLUMN_NAME AS c, DATA_TYPE AS d
       FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND DATA_TYPE IN ('text','mediumtext','longtext','json')`
  );
  return cols.map((x) => ({ ...x, registered: !!TABLES[x.t] }));
}

const SKIP_FILE = path.join(STORAGE_DIR, 'migration-skip.json');
const loadSkip = () => { try { return JSON.parse(fs.readFileSync(SKIP_FILE, 'utf8')); } catch { return {}; } };
const saveSkip = (o) => { fs.mkdirSync(STORAGE_DIR, { recursive: true }); fs.writeFileSync(SKIP_FILE, JSON.stringify(o, null, 1)); };
const skipKey = (t, c, id) => `${t}.${c}.${id}`;
const skippedIds = (skip, t, c) =>
  Object.keys(skip).filter((k) => k.startsWith(`${t}.${c}.`)).map((k) => k.slice(`${t}.${c}.`.length));

function logLine(msg) {
  try { fs.mkdirSync(STORAGE_DIR, { recursive: true }); fs.appendFileSync(path.join(STORAGE_DIR, 'migration.log'), `${new Date().toISOString()} ${msg}\n`); } catch { /* ignore */ }
}

/* ------------------------------------------------------------------- status */

/** Read-only preview: what is still inside MySQL, what cannot be moved, which
 *  tables are not covered by TABLES. Never writes anything. */
async function pruneSkip(skip) {
  // forget entries whose row was deleted or no longer contains base64
  let changed = false;
  for (const key of Object.keys(skip)) {
    const [t, c, ...rest] = key.split('.');
    const id = rest.join('.');
    if (!TABLES[t]) { delete skip[key]; changed = true; continue; }
    try {
      const [[r]] = await pool.query(`SELECT COUNT(*) AS n FROM ${q(t)} WHERE ${q(TABLES[t].pk)} = ? AND ${HAS_B64(c)}`, [id]);
      if (!r.n) { delete skip[key]; changed = true; }
    } catch { delete skip[key]; changed = true; }
  }
  if (changed) { try { saveSkip(skip); } catch { /* ignore */ } }
  return skip;
}

export async function migrationStatus() {
  const skip = await pruneSkip(loadSkip());
  const cols = await allTextColumns();
  const pending = [];
  const unregistered = [];
  let totalMb = 0;

  for (const { t, c, registered } of cols) {
    if (!registered) {
      const [[r]] = await pool.query(`SELECT COUNT(*) AS n FROM ${q(t)} WHERE ${HAS_B64(c)}`);
      if (r.n > 0) unregistered.push({ table: t, column: c, rows: Number(r.n) });
      continue;
    }
    const pk = TABLES[t].pk;
    const ids = skippedIds(skip, t, c);
    const notIn = ids.length ? ` AND ${q(pk)} NOT IN (${ids.map(() => '?').join(',')})` : '';
    const [[r]] = await pool.query(
      `SELECT COUNT(*) AS n, COALESCE(SUM(CHAR_LENGTH(CAST(${q(c)} AS CHAR))),0) AS chars
         FROM ${q(t)} WHERE ${HAS_B64(c)}${notIn}`,
      ids
    );
    if (r.n > 0) {
      const mb = +(Number(r.chars) / 1048576).toFixed(1);
      totalMb += mb;
      pending.push({ table: t, column: c, rows: Number(r.n), mb });
    }
  }
  const skipped = Object.entries(skip).map(([k, v]) => ({ row: k, ...v }));
  return {
    storage: storageInfo({ probe: false }),
    totalMbStillInsideDb: +totalMb.toFixed(1),
    pending,
    skippedRows: skipped,
    tablesNotCoveredByTABLES: unregistered
  };
}

/* ----------------------------------------------------------------- migration */

/**
 * Process up to `limit` rows (largest first), stopping early after `maxMs`.
 * dryRun is strictly read-only: no files, no folders, no DB changes.
 */
export async function migrateBatch({ limit = 25, maxMs = 40000, dryRun = false } = {}) {
  const started = Date.now();
  if (!ENABLED) throw new Error('Document storage is not enabled (UPLOAD_DIR not set / no dte-files folder). Nothing was changed.');
  if (!dryRun) {
    const info = storageInfo();
    if (!info.writable) throw new Error(`Storage folder not writable: ${info.dir} (${info.error})`);
  }
  const skip = loadSkip();
  let skipChanged = false;
  let rowsDone = 0, bytesMoved = 0, newlySkipped = 0;
  const errors = [];
  const cols = (await allTextColumns()).filter((x) => x.registered);

  outer:
  for (const { t, c, d } of cols) {
    const pk = TABLES[t].pk;
    const ids = skippedIds(skip, t, c);
    const notIn = ids.length ? ` AND ${q(pk)} NOT IN (${ids.map(() => '?').join(',')})` : '';
    const [cand] = await pool.query(
      `SELECT ${q(pk)} AS id FROM ${q(t)} WHERE ${HAS_B64(c)}${notIn}
        ORDER BY CHAR_LENGTH(CAST(${q(c)} AS CHAR)) DESC LIMIT ?`,
      [...ids, limit]
    );
    for (const { id } of cand) {
      if (rowsDone >= limit || Date.now() - started > maxMs) break outer;
      const [[row]] = await pool.query(`SELECT ${q(c)} AS v FROM ${q(t)} WHERE ${q(pk)} = ?`, [id]);
      if (!row || row.v == null) continue;

      let val = row.v;
      if (typeof val === 'string' && (d === 'json')) { try { val = JSON.parse(val); } catch { /* keep text */ } }
      const before = typeof val === 'string' ? val.length : JSON.stringify(val).length;

      let next;
      try {
        next = externalize(val, { dryRun }); // real run: written + re-opened + SHA-256 checked
      } catch (e) {
        errors.push({ table: t, column: c, id, error: e.message });
        logLine(`FAILED ${t}.${c} id=${id}: ${e.message}`);
        if (errors.length >= 5) break outer; // storage is clearly broken: stop, change nothing more
        continue;
      }
      const after = typeof next === 'string' ? next.length : JSON.stringify(next).length;

      if (after >= before) {
        // Nothing eligible in this value (e.g. only tiny data URLs, or unusual format).
        // Remember it so it never blocks or loops; it is listed for manual review.
        skip[skipKey(t, c, id)] = { reason: 'no document large enough to move', chars: before, at: new Date().toISOString() };
        skipChanged = true; newlySkipped++;
        continue;
      }
      if (!dryRun) {
        const toSave = typeof next === 'string' ? next : JSON.stringify(next);
        await pool.query(`UPDATE ${q(t)} SET ${q(c)} = ? WHERE ${q(pk)} = ?`, [toSave, id]);
        logLine(`OK ${t}.${c} id=${id} freed ${((before - after) / 1048576).toFixed(2)} MB`);
      }
      rowsDone++;
      bytesMoved += before - after;
    }
  }
  if (skipChanged && !dryRun) saveSkip(skip);
  return {
    dryRun,
    rowsMigrated: rowsDone,
    mbMovedOutOfDb: +(bytesMoved / 1048576).toFixed(1),
    newlySkipped,
    errors: errors.slice(0, 20),
    finished: rowsDone === 0 && errors.length === 0,
    seconds: +((Date.now() - started) / 1000).toFixed(1)
  };
}

/* ------------------------------------------------------------- verification */

const NAME_RE = /^[a-f0-9]{64}\.[a-z0-9]{1,8}$/;
const REF_RE = /dtefile:\/\/([a-f0-9]{64}\.[a-z0-9]{1,8})/g;
const PROGRESS = path.join(STORAGE_DIR, 'verify-progress.json');

async function collectReferences() {
  const refs = new Map(); // file -> first place seen
  for (const { t, c } of (await allTextColumns()).filter((x) => x.registered)) {
    const pk = TABLES[t].pk;
    const [rows] = await pool.query(
      `SELECT ${q(pk)} AS id, CAST(${q(c)} AS CHAR) AS v FROM ${q(t)} WHERE INSTR(CAST(${q(c)} AS CHAR), 'dtefile://') > 0`
    );
    for (const { id, v } of rows) {
      for (const m of String(v).matchAll(REF_RE)) if (!refs.has(m[1])) refs.set(m[1], `${t}.${c}.${id}`);
    }
  }
  return refs;
}

function listDiskFiles() {
  const out = [];
  if (!fs.existsSync(STORAGE_DIR)) return out;
  for (const d of fs.readdirSync(STORAGE_DIR, { withFileTypes: true })) {
    if (!d.isDirectory() || d.name.length !== 2) continue;
    for (const f of fs.readdirSync(path.join(STORAGE_DIR, d.name))) {
      if (NAME_RE.test(f)) out.push({ name: f, size: fs.statSync(path.join(STORAGE_DIR, d.name, f)).size });
    }
  }
  return out;
}

/**
 * Chunked (each call stays inside the web-request time limit):
 *   call with offset=0, then offset=nextOffset ... until done:true.
 * Re-hashes every referenced file. When done, the final answer also checks that
 * no movable base64 is left, no table is outside TABLES, and reports orphan files.
 * `readyToOptimize` is true ONLY if every one of those conditions holds.
 */
export async function verifyMigrated({ offset = 0, maxMs = 30000 } = {}) {
  const started = Date.now();
  const refs = await collectReferences();
  const names = [...refs.keys()].sort();
  let state = { problems: [] };
  if (offset > 0) { try { state = JSON.parse(fs.readFileSync(PROGRESS, 'utf8')); } catch { state = { problems: [] }; } }

  let i = offset;
  for (; i < names.length && Date.now() - started < maxMs; i++) {
    const st = checkStoredFile(names[i]);
    if (st !== 'ok') state.problems.push({ file: names[i], firstSeenAt: refs.get(names[i]), problem: st });
  }
  try { fs.mkdirSync(STORAGE_DIR, { recursive: true }); fs.writeFileSync(PROGRESS, JSON.stringify(state)); } catch { /* ignore */ }

  if (i < names.length) return { done: false, nextOffset: i, totalFiles: names.length, problemsSoFar: state.problems.length };

  const status = await migrationStatus();
  const disk = listDiskFiles();
  const referenced = new Set(names);
  const orphans = disk.filter((f) => !referenced.has(f.name));
  const movableRowsLeft = status.pending.reduce((a, x) => a + x.rows, 0);
  const bigSkipped = status.skippedRows.filter((x) => x.chars >= BIG_SKIPPED_CHARS);
  const checks = {
    allReferencedFilesPresentAndCorrect: state.problems.length === 0,
    noMovableBase64LeftInDb: movableRowsLeft === 0,
    noLargeRowsSkipped: bigSkipped.length === 0,
    noTablesOutsideTABLESWithBase64: status.tablesNotCoveredByTABLES.length === 0
  };
  return {
    done: true,
    totalFilesChecked: names.length,
    problems: state.problems.slice(0, 50),
    checks,
    readyToOptimize: Object.values(checks).every(Boolean),
    stillInsideDb: status.pending,
    largeRowsSkipped: bigSkipped,
    tablesNotCoveredByTABLES: status.tablesNotCoveredByTABLES,
    orphanFiles: { count: orphans.length, mb: +(orphans.reduce((a, f) => a + f.size, 0) / 1048576).toFixed(1), note: 'report only - nothing is deleted automatically' }
  };
}
