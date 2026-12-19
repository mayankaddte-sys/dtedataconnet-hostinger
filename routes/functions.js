import express from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { STORAGE_DIR, ENABLED } from '../backend-lib/fileStore.js';
import { sendEmail } from '../backend-lib/mailer.js';
import { migrateBatch, migrationStatus, verifyMigrated } from '../backend-lib/fileMigration.js';

const router = express.Router();

// POST /api/functions/send-email
// body: { to, subject, html, text }
// Matches emailPasswordReset.ts / emailReminderEngine.ts's
// supabase.functions.invoke('send-email', { body: {...} }) call shape.
router.post('/send-email', async (req, res) => {
  const { to, subject, html, text } = req.body;
  if (!to || !subject) {
    return res.status(400).json({ error: 'Missing to/subject' });
  }

  try {
    await sendEmail({ to, subject, html, text });
    res.json({ data: { success: true }, error: null });
  } catch (err) {
    console.error('send-email failed', err);
    res.status(500).json({ error: err.message || 'Failed to send email' });
  }
});

// POST /api/functions/send-email-batch
// body: { messages: [{ to, subject, html, text }, ...] }
//
// Replaces N separate client-side fetches (one per recipient) with a
// single HTTP request carrying the whole batch. The server fans them out
// itself with a small worker pool (CONCURRENCY) so we don't hammer the
// SMTP server with 286 simultaneous connections either — just controlled,
// bounded parallelism on the one machine best placed to manage it.
//
// Always responds 200 with a per-message results array (never a single
// pass/fail for the whole batch) so a handful of bad addresses can't take
// down delivery to everyone else in the batch.
router.post('/send-email-batch', async (req, res) => {
  const { messages } = req.body;
  if (!Array.isArray(messages) || messages.length === 0) {
    return res.json({ data: { results: [] }, error: null });
  }

  const CONCURRENCY = 10;
  const results = new Array(messages.length);
  let cursor = 0;

  async function worker() {
    while (cursor < messages.length) {
      const i = cursor++;
      const { to, subject, html, text } = messages[i] || {};
      if (!to || !subject) {
        results[i] = { to, success: false, error: 'Missing to/subject' };
        continue;
      }
      try {
        await sendEmail({ to, subject, html, text });
        results[i] = { to, success: true };
      } catch (err) {
        console.error(`send-email-batch failed for ${to}`, err);
        results[i] = { to, success: false, error: err.message || 'Failed to send email' };
      }
    }
  }

  const workerCount = Math.min(CONCURRENCY, messages.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  res.json({ data: { results }, error: null });
});

// One-off maintenance: move documents stored inside MySQL onto disk.
// Disabled unless ADMIN_MIGRATE_TOKEN is set in the environment; callers must
// also send it in the x-admin-token header (on top of the normal x-api-key).
//   POST /api/functions/migrate-files   body: { "dryRun": true|false, "limit": 25 }
//   GET  /api/functions/migrate-files            -> light status (table sizes, progress, skipped rows)
//   GET  /api/functions/migrate-files?full=1     -> also counts rows still holding base64 (slow; use AFTER migrating)
//   GET  /api/functions/migrate-files?verify=1   -> re-hash every migrated file on disk
// The admin token is read on EVERY request from either
//   1) the ADMIN_MIGRATE_TOKEN environment variable, or
//   2) the file  <storage folder>/migrate-token.txt   (line 1 = token, optional line 2 = UTC expiry)
// Deleting the file (or the variable) switches the endpoint off immediately - no redeploy.
function readAdminToken() {
  if (process.env.ADMIN_MIGRATE_TOKEN) return { token: process.env.ADMIN_MIGRATE_TOKEN, until: process.env.ADMIN_MIGRATE_UNTIL || '' };
  if (!ENABLED) return null;
  try {
    const lines = fs.readFileSync(path.join(STORAGE_DIR, 'migrate-token.txt'), 'utf8')
      .replace(/^\uFEFF/, '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
    return lines[0] ? { token: lines[0], until: lines[1] || '' } : null;
  } catch { return null; }
}
function adminOnly(req, res, next) {
  const cfg = readAdminToken();
  if (!cfg || cfg.token.length < 16) return res.status(404).json({ error: 'Not enabled' }); // too short = refused
  if (cfg.until && !(Date.now() < Date.parse(cfg.until))) return res.status(404).json({ error: 'Not enabled' });
  const given = Buffer.from(String(req.header('x-admin-token') || ''));
  const want = Buffer.from(cfg.token);
  if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) return res.status(403).json({ error: 'Forbidden' });
  next();
}
router.get('/migrate-files', adminOnly, async (req, res) => {
  try {
    const data = req.query.verify
      ? await verifyMigrated({ offset: Number(req.query.offset) || 0 })
      : await migrationStatus({ full: !!req.query.full });
    res.json({ data, error: null });
  } catch (e) { console.error(e); res.status(500).json({ error: e.message }); }
});
router.post('/migrate-files', adminOnly, async (req, res) => {
  try {
    const { limit, dryRun, restart } = req.body || {};
    res.json({ data: await migrateBatch({ limit: Math.min(Number(limit) || 25, 100), dryRun: !!dryRun, restart: !!restart }), error: null });
  } catch (e) { console.error(e); res.status(500).json({ error: e.message }); }
});

export default router;
