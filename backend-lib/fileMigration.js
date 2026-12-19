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

const LARGE_UNSCANNED_MB = 200; // an uncovered table bigger than this is reported, not scanned

async function tableSizes() {
  const [r] = await pool.query(
    `SELECT TABLE_NAME AS t, ROUND((DATA_LENGTH+INDEX_LENGTH)/1048576) AS mb
       FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()`
  );
  return Object.fromEntries(r.map((x) => [x.t, Number(x.mb)]));
}

const PROGRESS_FILE = path.join(STORAGE_DIR, 'migration-progress.json');
const loadProgress = () => { try { return JSON.parse(fs.readFileSync(PROGRESS_FILE, 'utf8')); } catch { return { cursors: {}, done: {} }; } };
const saveProgress = (p) => { fs.mkdirSync(STORAGE_DIR, { recursive: true }); fs.writeFileSync(PROGRESS_FILE, JSON.stringify(p)); };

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

/**
 * Light by default: table sizes (instant), progress, rows that cannot be moved, and
 * tables outside TABLES. It does NOT read the big tables.
 * { full: true } additionally counts the rows that still hold base64 - that reads every
 * text column, so use it only AFTER the migration (tables are small by then).
 */
export async function migrationStatus({ full = false } = {}) {
  const skip = await pruneSkip(loadSkip());
  const cols = await allTextColumns();
  const sizes = await tableSizes();
  const pending = [];
  const unregistered = [];
  const unscanned = [];
  let totalMb = 0;

  for (const { t, c, registered } of cols) {
    if (!registered) {
      if ((sizes[t] || 0) > LARGE_UNSCANNED_MB) { if (!unscanned.includes(t)) unscanned.push(t); continue; }
      const [[r]] = await pool.query(`SELECT COUNT(*) AS n FROM ${q(t)} WHERE ${HAS_B64(c)}`);
      if (r.n > 0) unregistered.push({ table: t, column: c, rows: Number(r.n) });
      continue;
    }
    if (!full) continue;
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
  const progress = loadProgress();
  return {
    storage: storageInfo({ probe: false }),
    tableSizesMb: Object.fromEntries(Object.entries(sizes).filter(([, mb]) => mb > 0)),
    progress: { tablesFinished: Object.keys(progress.done || {}), position: progress.cursors || {} },
    pending: full ? pending : 'not counted (reading the big tables is slow) - add ?full=1 only after the migration',
    totalMbStillInsideDb: full ? +totalMb.toFixed(1) : null,
    skippedRows: Object.entries(skip).map(([k, v]) => ({ row: k, ...v })),
    tablesNotCoveredByTABLES: unregistered,
    largeTablesNotScanned: unscanned
  };
}

/* ----------------------------------------------------------------- migration */

const PAGE = 3; // rows read per query - keeps memory small (one row can hold several MB)

/**
 * ONE pass over each table in primary-key order, remembering the position in
 * migration-progress.json. Every call does a bounded amount of work (limit migrated
 * rows or maxMs), so nothing is ever re-scanned and each call is short.
 * dryRun is strictly read-only: no files, no folders, no DB changes, no progress saved.
 * Calling again after "finished" starts a fresh (cheap) pass; { restart: true } forces it.
 */
export async function migrateBatch({ limit = 25, maxMs = 40000, dryRun = false, restart = false } = {}) {
  const started = Date.now();
  if (!ENABLED) throw new Error('Document storage is not enabled (no dte-files folder found). Nothing was changed.');
  if (!dryRun) {
    const info = storageInfo();
    if (!info.writable) throw new Error(`Storage folder not writable: ${info.dir} (${info.error})`);
  }
  const skip = loadSkip();
  let skipChanged = false;
  let progress = restart || dryRun ? { cursors: {}, done: {} } : loadProgress();

  const cols = (await allTextColumns()).filter((x) => x.registered);
  const byTable = {};
  for (const c of cols) (byTable[c.t] ||= []).push(c);
  const tableNames = Object.keys(byTable).sort();
  if (!dryRun && tableNames.length && tableNames.every((t) => progress.done[t])) progress = { cursors: {}, done: {} };

  let rowsDone = 0, examined = 0, bytesMoved = 0, newlySkipped = 0, stopped = false;
  const errors = [];

  try {
    for (const t of tableNames) {
      if (progress.done[t]) continue;
      const pk = TABLES[t].pk;
      const tcols = byTable[t];
      const colList = tcols.map((x) => q(x.c)).join(', ');
      for (;;) {
        if (rowsDone >= limit || Date.now() - started > maxMs) { stopped = true; break; }
        const cur = progress.cursors[t];
        const [rows] = await pool.query(
          `SELECT ${q(pk)} AS __pk, ${colList} FROM ${q(t)} ${cur != null ? `WHERE ${q(pk)} > ?` : ''} ORDER BY ${q(pk)} LIMIT ?`,
          cur != null ? [cur, PAGE] : [PAGE]
        );
        if (!rows.length) { progress.done[t] = true; break; }

        for (const row of rows) {
          examined++;
          const updates = {};
          for (const { c } of tcols) {
            let val = row[c];
            if (val == null) continue;
            const raw = typeof val === 'string' ? val : JSON.stringify(val);
            if (!raw.includes(';base64,')) continue;
            if (typeof val === 'string' && /^\s*[\[{]/.test(val)) { try { val = JSON.parse(val); } catch { /* keep as text */ } }
            let next;
            try {
              next = externalize(val, { dryRun }); // real run: written + re-opened + SHA-256 checked
            } catch (e) {
              errors.push({ table: t, column: c, id: row.__pk, error: e.message });
              logLine(`FAILED ${t}.${c} id=${row.__pk}: ${e.message}`);
              if (errors.length >= 5) { stopped = true; break; } // storage is clearly broken: stop
              continue;
            }
            const nextRaw = typeof next === 'string' ? next : JSON.stringify(next);
            if (nextRaw.length >= raw.length) {
              // nothing eligible here (e.g. only tiny data URLs): remember it, list it, never loop on it
              skip[skipKey(t, c, row.__pk)] = { reason: 'no document large enough to move', chars: raw.length, at: new Date().toISOString() };
              skipChanged = true; newlySkipped++;
              continue;
            }
            updates[c] = nextRaw;
            bytesMoved += raw.length - nextRaw.length;
          }
          if (stopped) break; // row not finished: cursor stays before it, it is retried next call
          const names = Object.keys(updates);
          if (names.length) {
            if (!dryRun) {
              await pool.query(
                `UPDATE ${q(t)} SET ${names.map((k) => `${q(k)} = ?`).join(', ')} WHERE ${q(pk)} = ?`,
                [...names.map((k) => updates[k]), row.__pk]
              );
              logLine(`OK ${t} id=${row.__pk} columns=${names.join(',')}`);
            }
            rowsDone++;
          }
          progress.cursors[t] = row.__pk;
        }
        if (stopped) break;
      }
      if (stopped) break;
    }
  } finally {
    if (!dryRun) {
      try { if (skipChanged) saveSkip(skip); saveProgress(progress); } catch (e) { logLine(`could not save progress: ${e.message}`); }
    }
  }
  const allDone = tableNames.length > 0 && tableNames.every((t) => progress.done[t]);
  return {
    dryRun,
    rowsMigrated: rowsDone,
    rowsExamined: examined,
    mbMovedOutOfDb: +(bytesMoved / 1048576).toFixed(1),
    newlySkipped,
    errors: errors.slice(0, 20),
    finished: allDone && errors.length === 0,
    tablesFinished: Object.keys(progress.done),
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

  const status = await migrationStatus({ full: true });
  const disk = listDiskFiles();
  const referenced = new Set(names);
  const orphans = disk.filter((f) => !referenced.has(f.name));
  const movableRowsLeft = status.pending.reduce((a, x) => a + x.rows, 0);
  const bigSkipped = status.skippedRows.filter((x) => x.chars >= BIG_SKIPPED_CHARS);
  const checks = {
    allReferencedFilesPresentAndCorrect: state.problems.length === 0,
    noMovableBase64LeftInDb: movableRowsLeft === 0,
    noLargeRowsSkipped: bigSkipped.length === 0,
    noTablesOutsideTABLESWithBase64: status.tablesNotCoveredByTABLES.length === 0,
    noLargeUncoveredTablesLeftUnscanned: status.largeTablesNotScanned.length === 0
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
    largeTablesNotScanned: status.largeTablesNotScanned,
    orphanFiles: { count: orphans.length, mb: +(orphans.reduce((a, f) => a + f.size, 0) / 1048576).toFixed(1), note: 'report only - nothing is deleted automatically' }
  };
}
