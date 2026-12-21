/* Bulk download of the files that field units submitted for one demand (requisition).

   Builds one or more ZIP files, laid out as
       <mandal>/<unit name> (<unit id>)/<files of that unit>
   plus an index spreadsheet (_index.csv) listing every unit, its status and its files.

   Loading is done one submission at a time (a few in parallel) through `fetchFull`, the same
   call the portal already uses when a single submission is opened, so no heavy "load
   everything" request is made. Each file is turned into bytes immediately and the original
   base64 text is dropped, which keeps browser memory low. */
import JSZip from 'jszip';
import { FieldUnit, Requisition, SubmissionRecord } from '../types/portal';

export interface BulkProgress {
  done: number;
  total: number;
  label: string;
}

export interface BulkZipResult {
  parts: { blob: Blob; name: string }[];
  units: number;
  files: number;
  unitsWithoutFiles: number;
  failed: { unit: string; reason: string }[];
  totalMb: number;
}

export interface BulkOptions {
  requisition: Pick<Requisition, 'requisitionNumber' | 'title'>;
  /** units to export, already filtered (zone / status / search) by the screen */
  units: FieldUnit[];
  submissions: SubmissionRecord[];
  fetchFull: (submissionId: string) => Promise<SubmissionRecord | null>;
  onProgress?: (p: BulkProgress) => void;
  isCancelled?: () => boolean;
  /** a ZIP part is closed once it holds about this many bytes (default 250 MB) */
  partLimitBytes?: number;
  concurrency?: number;
}

const MIME_EXT: Record<string, string> = {
  'application/pdf': '.pdf',
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'application/msword': '.doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/vnd.ms-excel': '.xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'text/csv': '.csv',
  'text/plain': '.txt',
  'application/zip': '.zip'
};

/** safe for Windows/macOS folder and file names (Hindi letters are kept) */
export const cleanName = (s: string, max = 70): string =>
  (s || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .replace(/[. ]+$/, '') || 'unnamed';

const mimeOf = (dataUrl: string): string => (/^data:([^;,]+)/.exec(dataUrl)?.[1] || '').toLowerCase();

const withExt = (name: string, dataUrl: string): string => {
  const base = cleanName(name || 'file', 80);
  if (/\.[A-Za-z0-9]{1,6}$/.test(base)) return base;
  return base + (MIME_EXT[mimeOf(dataUrl)] || '');
};

async function toBytes(dataUrl: string): Promise<Uint8Array> {
  try {
    const r = await fetch(dataUrl);
    return new Uint8Array(await r.arrayBuffer());
  } catch {
    const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
}

interface Item { kind: string; name: string; dataUrl: string }

const isFileObject = (v: any): boolean =>
  v && typeof v === 'object' && !Array.isArray(v) && typeof v.name === 'string' && typeof v.dataUrl === 'string' && v.dataUrl.startsWith('data:');

function collectFormFiles(node: unknown, path: string, out: Item[]): void {
  if (Array.isArray(node)) { node.forEach((n, i) => collectFormFiles(n, `${path}${i + 1}`, out)); return; }
  if (!node || typeof node !== 'object') return;
  if (isFileObject(node)) { out.push({ kind: 'form', name: `${path ? path + '_' : ''}${(node as any).name}`, dataUrl: (node as any).dataUrl }); return; }
  Object.entries(node as Record<string, unknown>).forEach(([k, v]) => collectFormFiles(v, k, out));
}

/** every file a submission carries: signed letter, signature drawing, performa, and portal-form files */
export function collectItems(sub: SubmissionRecord): Item[] {
  const items: Item[] = [];
  const ok = (u?: string) => !!u && u.startsWith('data:');
  if (ok(sub.uploadedDocumentUrl)) items.push({ kind: 'letter', name: sub.uploadedDocumentName || 'signed-letter', dataUrl: sub.uploadedDocumentUrl! });
  if (ok(sub.digitalSignatureDataUrl) && sub.digitalSignatureDataUrl !== sub.uploadedDocumentUrl) {
    items.push({ kind: 'signature', name: 'digital-signature', dataUrl: sub.digitalSignatureDataUrl! });
  }
  if (ok(sub.performaSubmissionFileUrl)) items.push({ kind: 'performa', name: sub.performaSubmissionFileName || 'performa', dataUrl: sub.performaSubmissionFileUrl! });
  collectFormFiles(sub.data, '', items);
  // the same bytes must not be written twice
  const seen = new Set<string>();
  return items.filter((i) => (seen.has(i.dataUrl) ? false : (seen.add(i.dataUrl), true)));
}

const csvCell = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;

export async function buildSubmissionFileZips(opts: BulkOptions): Promise<BulkZipResult> {
  const { units, submissions, fetchFull, onProgress, isCancelled } = opts;
  const partLimit = opts.partLimitBytes ?? 250 * 1024 * 1024;
  const concurrency = Math.max(1, opts.concurrency ?? 3);

  const subByUnit = new Map(submissions.map((s) => [s.fieldUnitId, s]));
  const work = units.filter((u) => subByUnit.has(u.id)).sort((a, b) => (a.zone + a.name).localeCompare(b.zone + b.name, 'hi'));

  const parts: { blob: Blob; name: string }[] = [];
  let zip = new JSZip();
  let partBytes = 0;
  let totalBytes = 0;
  let fileCount = 0;
  let withoutFiles = 0;
  let done = 0;
  const failed: { unit: string; reason: string }[] = [];
  const rows: unknown[][] = [];
  const baseName = cleanName(opts.requisition.requisitionNumber.replace(/\//g, '-'), 60);

  const closePart = async () => {
    if (partBytes === 0) return;
    const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE' }); // PDFs/photos are already compressed
    parts.push({ blob, name: '' });
    zip = new JSZip();
    partBytes = 0;
  };

  // load in small parallel groups, but write to the ZIP strictly in order
  for (let start = 0; start < work.length; start += concurrency) {
    if (isCancelled?.()) throw new Error('CANCELLED');
    const group = work.slice(start, start + concurrency);
    const loaded = await Promise.all(group.map(async (unit) => {
      try {
        const full = await fetchFull(subByUnit.get(unit.id)!.id);
        return { unit, full, err: '' };
      } catch (e: any) {
        return { unit, full: null as SubmissionRecord | null, err: e?.message || 'load failed' };
      }
    }));

    for (const { unit, full, err } of loaded) {
      done++;
      const sub = subByUnit.get(unit.id)!;
      onProgress?.({ done, total: work.length, label: unit.name });
      if (!full) {
        failed.push({ unit: `${unit.name} (${unit.id})`, reason: err || 'submission not found' });
        rows.push([unit.name, unit.id, unit.zone, unit.district, sub.status, sub.submittedAt, 'LOAD FAILED', '', 0, '', '']);
        continue;
      }
      const items = collectItems(full);
      if (items.length === 0) withoutFiles++;
      const folder = `${cleanName(unit.zone || 'zone', 40)}/${cleanName(unit.name, 55)} (${cleanName(unit.id, 25)})`;
      const written: string[] = [];
      let idx = 0;
      for (const it of items) {
        idx++;
        const bytes = await toBytes(it.dataUrl);
        const fname = `${idx}_${it.kind}_${withExt(it.name, it.dataUrl)}`;
        zip.file(`${folder}/${fname}`, bytes, { binary: true });
        partBytes += bytes.length;
        totalBytes += bytes.length;
        fileCount++;
        written.push(fname);
      }
      rows.push([
        unit.name, unit.id, unit.zone, unit.district, full.status, full.submittedAt,
        full.isLate ? 'हाँ' : 'नहीं', full.submittedByOfficer || '', written.length,
        written.join(' | '), `part ${parts.length + 1}`
      ]);
      if (partBytes >= partLimit) await closePart();
    }
  }

  // index sheet goes into the last part (BOM so Excel shows Hindi correctly)
  const header = ['इकाई', 'इकाई ID', 'मण्डल', 'जनपद', 'स्थिति', 'जमा करने का समय', 'विलंब', 'अधिकारी', 'फ़ाइलें (संख्या)', 'फ़ाइलों के नाम', 'ZIP भाग'];
  const csv = '\uFEFF' + [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
  zip.file('_index.csv', csv);
  partBytes += csv.length;
  if (failed.length) {
    zip.file('_failed.txt', failed.map((f) => `${f.unit}: ${f.reason}`).join('\n'));
  }
  await closePart();

  const n = parts.length;
  parts.forEach((p, i) => { p.name = n === 1 ? `${baseName}_files.zip` : `${baseName}_files_part${i + 1}of${n}.zip`; });

  return {
    parts,
    units: work.length,
    files: fileCount,
    unitsWithoutFiles: withoutFiles,
    failed,
    totalMb: +(totalBytes / 1048576).toFixed(1)
  };
}

/** browser only: save each ZIP part to the user's computer */
export async function saveZipParts(parts: { blob: Blob; name: string }[]): Promise<void> {
  for (const p of parts) {
    const url = URL.createObjectURL(p.blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = p.name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    await new Promise((r) => setTimeout(r, 900)); // let the browser start each download
  }
}
