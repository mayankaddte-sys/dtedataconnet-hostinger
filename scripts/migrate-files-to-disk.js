// Usage (on the Hostinger server, SSH, from the app folder):
//   node scripts/migrate-files-to-disk.js --dry-run     # preview only
//   node scripts/migrate-files-to-disk.js               # do it
import 'dotenv/config';
import { migrateBatch, migrationStatus } from '../backend-lib/fileMigration.js';

const dryRun = process.argv.includes('--dry-run');
console.log(JSON.stringify(await migrationStatus(), null, 2));
let total = 0, mb = 0;
for (;;) {
  const r = await migrateBatch({ limit: 25, maxMs: 60000, dryRun });
  total += r.rowsMigrated; mb += r.mbMovedOutOfDb;
  console.log(`batch: ${r.rowsMigrated} rows, ${r.mbMovedOutOfDb} MB moved (total ${total} rows, ${mb.toFixed(1)} MB)`);
  if (r.finished || dryRun || (r.rowsMigrated === 0)) break;
}
console.log(dryRun ? 'DRY RUN - nothing changed.' : 'Done. Now run OPTIMIZE TABLE on the big tables (see guide).');
process.exit(0);
