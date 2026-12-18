# Move uploaded documents out of MySQL (database is ~97% full)

Signed letters, e-signatures, order PDFs and file fields were stored INSIDE MySQL as
base64 text. They now go to a folder on the server; MySQL keeps only a ~80-byte
reference. Screens need no change - the server returns each document as before.
Documents are never exposed at a public URL; they are served only through the API.

ROLLBACK POINT: keep the 16 Dec database + files backups untouched until step 9.

## 1. Folder and settings (stops the database growing)
1. File Manager: create a folder OUTSIDE the app and OUTSIDE public_html, e.g.
   `/home/u161347890/dte-files`.
2. hPanel > Environment variables:
   - `UPLOAD_DIR` = `/home/u161347890/dte-files`
   (Do NOT add the migration token yet - see step 5.)
3. Deploy, then read Runtime logs. Required line:
   `File storage: {"dir":"/home/u161347890/dte-files","writable":true,"strict":true}`
   `strict:true`: if the folder ever fails, the save is REJECTED with a clear error and
   nothing is stored - it never silently falls back to MySQL.

## 2. Test with ONE real document
On a test requisition, submit as an ITI with a small signed letter. Then:
- open/download it from the Directorate side and again from the ITI side;
- phpMyAdmin: `SELECT LENGTH(uploaded_document_url), LEFT(uploaded_document_url,20)
  FROM submissions ORDER BY submitted_at DESC LIMIT 1;`  -> ~78 bytes, `dtefile://...`
- confirm a file now exists inside the dte-files folder.
Every upload re-checks the file on disk by SHA-256 (a damaged copy is repaired
automatically from the uploaded bytes).
Deleting a submission removes the database record only; the file stays on disk
(identical files are shared). Disk has room; orphans are only REPORTED in step 7.

## 3. Backups of the new folder
A 16 Dec backup cannot contain these files. Ask Hostinger (or test a restore) that
dte-files is inside the Files backup; take a fresh backup after the migration.

## 4. Where the migration runs - protect the token
The migration is an admin endpoint. Treat its token like a password:
- Prefer SSH if you have it: `node scripts/migrate-files-to-disk.js --dry-run`, then
  without `--dry-run` (no token, no browser needed).
- Otherwise use the browser steps below, in a PRIVATE/INCOGNITO window with
  extensions disabled, on your own computer. Never put the token in a URL, a
  screenshot, a chat message or a file in the project.
- Set BOTH in Environment variables only for the migration day, then redeploy:
  `ADMIN_MIGRATE_TOKEN` = long random secret
  `ADMIN_MIGRATE_UNTIL` = a time ~24 h ahead, UTC, e.g. `2026-12-19T18:00:00Z`
  (the endpoint switches itself off after that moment).
- When finished: DELETE both variables and redeploy (that also rotates the token).

## 5. Preview - strictly read-only (writes no files, changes no rows)
Console (F12) on the portal page:
    fetch('/api/functions/migrate-files',{headers:{'x-api-key':'YOUR_API_KEY','x-admin-token':'YOUR_TOKEN'}}).then(r=>r.json()).then(console.log)
Shows rows and MB still inside MySQL per table.column, rows that cannot be moved,
and any table NOT covered by the migration list (`tablesNotCoveredByTABLES` - must
be empty; if not, send it to me before continuing).
Optional dry run of a batch (also read-only):
    fetch('/api/functions/migrate-files',{method:'POST',headers:{'content-type':'application/json','x-api-key':'YOUR_API_KEY','x-admin-token':'YOUR_TOKEN'},body:JSON.stringify({dryRun:true,limit:5})}).then(r=>r.json()).then(console.log)

## 6. Migrate in small batches (resumable)
A tiny batch first; then check some OLD documents still open in the portal:
    fetch('/api/functions/migrate-files',{method:'POST',headers:{'content-type':'application/json','x-api-key':'YOUR_API_KEY','x-admin-token':'YOUR_TOKEN'},body:JSON.stringify({limit:5})}).then(r=>r.json()).then(console.log)
Then the full run (stops on errors; repeats until `finished:true`; keep the tab open):
    (async()=>{for(;;){const r=await fetch('/api/functions/migrate-files',{method:'POST',headers:{'content-type':'application/json','x-api-key':'YOUR_API_KEY','x-admin-token':'YOUR_TOKEN'},body:JSON.stringify({limit:25})});const j=await r.json();console.log(j.data||j);if(!j.data||j.data.finished||j.data.errors?.length)break;}})()
- Each file is written, re-opened and SHA-256 checked BEFORE its row is shortened.
- Stops after 5 failures; errors are returned and logged in `dte-files/migration.log`.
- A row with nothing movable is remembered in `migration-skip.json` and reported,
  so it can never loop or block the others.
- If a batch fails after writing a file, the file is simply an orphan (harmless;
  re-running reuses it).

## 7. Verify - ALL of this must be true before any Optimize
Run until `done:true` (it re-hashes every file in chunks):
    (async()=>{let o=0;for(;;){const j=(await (await fetch('/api/functions/migrate-files?verify=1&offset='+o,{headers:{'x-api-key':'YOUR_API_KEY','x-admin-token':'YOUR_TOKEN'}})).json()).data;console.log(j);if(!j||j.done)break;o=j.nextOffset;}})()
The final answer must show `"readyToOptimize":true`, meaning all four checks pass:
  allReferencedFilesPresentAndCorrect, noMovableBase64LeftInDb,
  noLargeRowsSkipped, noTablesOutsideTABLESWithBase64.
`orphanFiles` is a report only; nothing is deleted automatically.
Also open several OLD signed letters and order PDFs in the portal.

## 8. Only now reclaim the space
Moving documents out is what fixes the database; "Optimize table" just returns the
freed pages. In phpMyAdmin (Operations > Optimize table), smallest big table first;
it needs temporary room about the size of the compacted table, so check free space in
hPanel > Databases before each. Refresh hPanel > Databases afterwards.

## 9. Finish
Delete `ADMIN_MIGRATE_TOKEN` and `ADMIN_MIGRATE_UNTIL`, redeploy, take a fresh Files +
Database backup, keep the 16 Dec ones a few days.

Note: lists such as the dashboard may still return whole documents when a screen asks
for all columns - that was already so before this change; it is a speed question, not a
storage one, and can be improved later by loading a document only when it is opened.
