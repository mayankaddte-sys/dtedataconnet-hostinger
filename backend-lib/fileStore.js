// Keeps uploaded documents (signed letters, e-signatures, order PDFs, ...) on
// the server's disk instead of inside MySQL.
//
//  * On the way IN  (upsert):  any "data:...;base64,..." string, however deep
//    inside a row, is written to disk and replaced by a short marker
//    "dtefile://<sha256>.<ext>".
//  * On the way OUT (select):  markers are turned back into the very same
//    data URL, so the React app keeps working exactly as before.
//
// Files are named by the SHA-256 of their content: identical uploads are
// stored once, and the marker for the same bytes is always the same string.
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Where documents live. Enabled ONLY when a permanent folder is configured:
//   1) UPLOAD_DIR (environment variable), or
//   2) a folder named "dte-files" that already exists in the account's home folder.
// If neither exists, nothing is moved to disk and documents stay in MySQL exactly
// as before - the app's own folder is replaced on every deploy, so it must never
// be used for documents.
// The app runs from /home/<user>/domains/<site>/hbuilds/versions/<id>/nodejs, so the
// account home and the site folder can be read from the app's own path - this works
// even if the host does not pass HOME or UPLOAD_DIR to the Node process.
// Preferred location: <site folder>/dte-files  (inside the area Hostinger backs up,
// outside public_html = never public, outside hbuilds = never wiped by a deploy).
const SITE_ROOT = (__dirname.match(/^(\/home\/[^/]+\/domains\/[^/]+)\//) || [])[1] || null;
const APP_HOME = (__dirname.match(/^(\/home\/[^/]+)\//) || [])[1] || null;
const FOLDER_CANDIDATES = [...new Set([
  SITE_ROOT && path.join(SITE_ROOT, 'dte-files'),
  path.join(os.homedir(), 'dte-files'),
  APP_HOME && path.join(APP_HOME, 'dte-files')
].filter(Boolean))];
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const EXISTING = FOLDER_CANDIDATES.filter(isDir);
const CONFIGURED = process.env.UPLOAD_DIR || EXISTING[0] || '';
export const ENABLED = !!CONFIGURED;
export const STORAGE_DIR = CONFIGURED ? path.resolve(CONFIGURED) : path.join(__dirname, '..', 'storage-disabled');
export const STORAGE_SOURCE = process.env.UPLOAD_DIR ? 'UPLOAD_DIR' : (ENABLED ? 'dte-files folder found automatically' : 'none');
// Older folders that may still hold documents saved earlier: READ-ONLY fallback, never written to.
const LEGACY_DIRS = EXISTING.map((d) => path.resolve(d)).filter((d) => d !== STORAGE_DIR);
// Paths only, never values of secrets: printed in the logs when storage is disabled.
const STORAGE_DEBUG = {
  uploadDirVariableSeen: !!process.env.UPLOAD_DIR,
  processHome: os.homedir(),
  siteFolderFromAppPath: SITE_ROOT,
  foldersLookedFor: FOLDER_CANDIDATES.map((p) => ({ path: p, exists: isDir(p) }))
};

// STRICT: once storage is enabled, a failed disk write must FAIL the save
// (clear error, nothing stored) instead of silently putting the document back
// into MySQL - that would hide a permissions/path problem and refill the DB.
export const STRICT = ENABLED && process.env.FILE_STORE_STRICT !== 'false';

const MARK = 'dtefile://';
const MARK_RE = /dtefile:\/\/([a-f0-9]{64})\.([a-z0-9]{1,8})/g;
const MIN_LEN = 4000; // tiny data URLs are not worth a file

const EXT_BY_MIME = {
  'application/pdf': 'pdf',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'text/plain': 'txt',
  'text/csv': 'csv',
  'application/zip': 'zip'
};
const MIME_BY_EXT = Object.fromEntries(
  Object.entries(EXT_BY_MIME).reverse().map(([m, e]) => [e, m]) // first mime wins (jpg -> image/jpeg)
);
MIME_BY_EXT.jpg = 'image/jpeg';

function parseDataUrl(s) {
  if (typeof s !== 'string' || s.length < MIN_LEN || !s.startsWith('data:')) return null;
  const i = s.indexOf(';base64,');
  if (i < 0 || i > 200) return null;
  const mime = s.slice(5, i).split(';')[0].trim().toLowerCase() || 'application/octet-stream';
  return { mime, b64: s.slice(i + 8) };
}

const pathFor = (name) => path.join(STORAGE_DIR, name.slice(0, 2), name);
// Where an existing document actually is: the current folder first, then older ones.
function findFile(name) {
  for (const dir of [STORAGE_DIR, ...LEGACY_DIRS]) {
    const f = path.join(dir, name.slice(0, 2), name);
    if (fs.existsSync(f)) return f;
  }
  return null;
}

const sha256File = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/** data URL -> marker. Returns null if not eligible.
 *  - dryRun:true is strictly READ-ONLY: it only computes the marker.
 *  - Otherwise the target file is ALWAYS hash-checked: a file that already exists
 *    under that name must hash to exactly its name, else it is atomically
 *    replaced from the uploaded bytes; a freshly written file is re-opened and
 *    re-hashed too. The marker is returned only when the file on disk is proven good.
 *  On a disk problem: throws in STRICT mode, otherwise returns null (value stays in MySQL). */
export function storeDataUrl(s, { dryRun = false } = {}) {
  if (!ENABLED) return null; // no permanent folder configured: leave the value in MySQL
  const p = parseDataUrl(s);
  if (!p) return null;
  try {
    const buf = Buffer.from(p.b64, 'base64');
    if (!buf.length) return null;
    const sha = crypto.createHash('sha256').update(buf).digest('hex');
    const ext = EXT_BY_MIME[p.mime] || 'bin';
    const name = `${sha}.${ext}`;
    if (dryRun) return MARK + name; // nothing is written, no folder is created
    const file = pathFor(name);
    let good = false;
    if (fs.existsSync(file) && fs.statSync(file).size === buf.length) good = sha256File(file) === sha;
    if (!good) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, buf);
      fs.renameSync(tmp, file); // atomic replace (also repairs a damaged copy)
      if (ext === 'bin') fs.writeFileSync(`${file}.mime`, p.mime);
      if (sha256File(file) !== sha) {
        try { fs.unlinkSync(file); } catch { /* ignore */ }
        throw new Error('read-back hash mismatch');
      }
    }
    return MARK + name;
  } catch (e) {
    console.error('fileStore: could not store document on disk:', e.message);
    if (STRICT) throw new Error(`Document storage unavailable (${e.message}). Nothing was saved - contact the administrator.`);
    return null;
  }
}

function loadMarker(name) {
  const file = findFile(name);
  if (!file) throw new Error('file not found in any storage folder');
  const buf = fs.readFileSync(file);
  const ext = name.split('.').pop();
  let mime = MIME_BY_EXT[ext];
  if (!mime) {
    try { mime = fs.readFileSync(`${file}.mime`, 'utf8').trim(); } catch { mime = 'application/octet-stream'; }
  }
  return `data:${mime};base64,${buf.toString('base64')}`;
}

function deepMap(v, fn) {
  if (typeof v === 'string') return fn(v);
  if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) v[i] = deepMap(v[i], fn); return v; }
  if (v && typeof v === 'object' && !(v instanceof Date) && !Buffer.isBuffer(v)) {
    for (const k of Object.keys(v)) v[k] = deepMap(v[k], fn);
    return v;
  }
  return v;
}

/** Replace every big data URL inside `value` with a marker. */
export const externalize = (value, opts = {}) => deepMap(value, (s) => storeDataUrl(s, opts) ?? s);

/** Turn markers back into data URLs (works on objects AND on raw JSON text). */
export const rehydrate = (value) =>
  deepMap(value, (s) => {
    if (!s.includes(MARK)) return s;
    return s.replace(MARK_RE, (m, sha, ext) => {
      try { return loadMarker(`${sha}.${ext}`); }
      catch (e) { console.error('fileStore: missing file', m, e.message); return m; }
    });
  });

export function storageInfo({ probe = true } = {}) {
  if (!ENABLED) {
    return { enabled: false, writable: false, strict: false, note: 'No permanent folder found - documents stay in MySQL.', debug: STORAGE_DEBUG };
  }
  if (!probe) { // read-only check: never creates folders or files
    try { fs.accessSync(STORAGE_DIR, fs.constants.W_OK); return { enabled: true, source: STORAGE_SOURCE, dir: STORAGE_DIR, olderFoldersStillRead: LEGACY_DIRS, writable: true, strict: STRICT }; }
    catch (e) { return { enabled: true, source: STORAGE_SOURCE, dir: STORAGE_DIR, writable: false, strict: STRICT, error: e.code === 'ENOENT' ? 'folder does not exist yet' : e.message }; }
  }
  try {
    fs.mkdirSync(STORAGE_DIR, { recursive: true });
    const probe = path.join(STORAGE_DIR, `.probe-${process.pid}`);
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    return { enabled: true, source: STORAGE_SOURCE, dir: STORAGE_DIR, olderFoldersStillRead: LEGACY_DIRS, writable: true, strict: STRICT };
  } catch (e) {
    return { enabled: true, source: STORAGE_SOURCE, dir: STORAGE_DIR, writable: false, strict: STRICT, error: e.message };
  }
}

/** Re-hash a stored file and compare with the SHA-256 in its name. */
export function checkStoredFile(name) {
  const file = findFile(name);
  if (!file) return 'missing';
  return sha256File(file) === name.split('.')[0] ? 'ok' : 'corrupt';
}
