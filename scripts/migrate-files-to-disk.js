// Usage (SSH, from the app folder):
//   node scripts/migrate-files-to-disk.js --dry-run     # read-only preview of the first rows
//   node scripts/migrate-files-to-disk.js               # do it (resumable)
//   node scripts/migrate-files-to-disk.js --restart     # start a fresh pass
import 'dotenv/config';
import { migrateBatch, migrationStatus } from '../backend-lib/fileMigration.js';

const dryRun = process.argv.includes('--dry-run');
const restart = process.argv.includes('--restart');
console.log(JSON.stringify(await migrationStatus(), null, 2));
let total = 0, mb = 0, first = true;
for (;;) {
  const r = await migrateBatch({ limit: 25, maxMs: 60000, dryRun, restart: restart && first });
  first = false;
  total += r.rowsMigrated; mb += r.mbMovedOutOfDb;
  console.log(`batch: migrated ${r.rowsMigrated}, examined ${r.rowsExamined}, ${r.mbMovedOutOfDb} MB moved (total ${total} rows, ${mb.toFixed(1)} MB)`);
  if (r.errors.length) { console.log('ERRORS', JSON.stringify(r.errors)); break; }
  if (r.finished || dryRun) break;
}
console.log(dryRun ? 'DRY RUN - nothing changed.' : 'Finished. Next: verify, then OPTIMIZE TABLE (see guide).');
process.exit(0);
