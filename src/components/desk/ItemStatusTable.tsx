import React, { useState } from 'react';
import { Requisition, SubmissionRecord, FieldUnit } from '../../types/portal';
import { getStoredSubmissionById } from '../../lib/storage';
import { ChecklistRow, YES, NO } from '../../utils/itemChecklist';

type Row = { district: string; unit: string; item: string; supplied: string; qty: string; deliveryDate: string; installed: string; demo: string };

const FILTERS: [string, string, (r: Row) => boolean][] = [
  ['all', 'सभी स्थिति', () => true],
  ['notSupplied', 'आपूर्ति नहीं हुई', r => r.supplied === NO],
  ['notInstalled', 'आपूर्ति हुई, स्थापित नहीं', r => r.supplied === YES && r.installed === NO],
  ['noDemo', 'स्थापित, प्रदर्शन नहीं', r => r.installed === YES && r.demo === NO],
  ['complete', 'पूर्ण (तीनों हाँ)', r => r.demo === YES],
  ['blank', 'सूचना अप्राप्त', r => !r.supplied]
];

/** Unit x item table: supplied, installed, demo. */
export const ItemStatusTable: React.FC<{
  requisition: Requisition;
  units: FieldUnit[];
  submissions: SubmissionRecord[];
}> = ({ requisition, units, submissions }) => {
  const fields = (requisition.customFields || []).filter(f => f.type === 'item_checklist');
  const [rows, setRows] = useState<Row[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [item, setItem] = useState('');
  const [status, setStatus] = useState('all');
  if (!fields.length) return null;

  const items = Array.from(new Set(fields.flatMap(f => f.options || [])));

  const load = async () => {
    setBusy(true);
    setError('');
    try {
      // latest submission of each unit
      const latest = new Map<string, SubmissionRecord>();
      [...submissions]
        .sort((a, b) => new Date(a.submittedAt).getTime() - new Date(b.submittedAt).getTime())
        .forEach(s => latest.set(s.fieldUnitId, s));
      const list = Array.from(latest.values());
      const full = new Map<string, SubmissionRecord>();
      for (let i = 0; i < list.length; i += 8) {
        const part = await Promise.all(list.slice(i, i + 8).map(s => getStoredSubmissionById(s.id)));
        part.forEach(s => s && full.set(s.fieldUnitId, s));
      }
      setRows(units.flatMap(u => fields.flatMap(f => {
        const saved = full.get(u.id)?.data?.[f.id];
        const byItem = new Map((Array.isArray(saved) ? (saved as unknown as ChecklistRow[]) : []).map(r => [r.item, r]));
        return (f.options || []).map(name => ({
          district: u.district,
          unit: u.name,
          item: name,
          supplied: byItem.get(name)?.supplied || '',
          qty: String(byItem.get(name)?.qty ?? ''),
          deliveryDate: byItem.get(name)?.deliveryDate || '',
          installed: byItem.get(name)?.installed || '',
          demo: byItem.get(name)?.demo || ''
        }));
      })));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'डेटा लोड नहीं हो सका।');
    } finally {
      setBusy(false);
    }
  };

  const q = search.trim().toLowerCase();
  const test = FILTERS.find(f => f[0] === status)![2];
  const shown = (rows || []).filter(r =>
    (!item || r.item === item) && test(r) && (!q || `${r.unit} ${r.district}`.toLowerCase().includes(q)));

  const download = () => {
    const cell = (v: string) => `"${(/^[=+\-@]/.test(v) ? "'" + v : v).replace(/"/g, '""')}"`;
    const csv = [['जनपद', 'इकाई', 'मद', 'आपूर्ति', 'मात्रा', 'आपूर्ति तिथि', 'स्थापित', 'प्रदर्शन'],
      ...shown.map(r => [r.district, r.unit, r.item, r.supplied, r.qty, r.deliveryDate, r.installed, r.demo])]
      .map(line => line.map(cell).join(',')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' }));
    a.download = `item-status-${requisition.requisitionNumber.replace(/[^\w-]+/g, '-')}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const input = 'text-xs px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg max-w-full';

  return (
    <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-bold text-sm text-slate-900 mr-auto">मद स्थिति तालिका (Supplied / Installed / Demo)</h3>
        <button type="button" onClick={load} disabled={busy} className="text-xs font-bold px-3 py-1.5 rounded-lg bg-indigo-600 text-white disabled:opacity-60">
          {busy ? 'लोड हो रहा है...' : rows ? 'रिफ्रेश' : 'तालिका देखें'}
        </button>
        {rows && <button type="button" onClick={download} className="text-xs font-bold px-3 py-1.5 rounded-lg bg-emerald-600 text-white">Excel (CSV)</button>}
      </div>
      {error && <div className="text-xs text-rose-700">{error}</div>}
      {rows && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <input value={search} onChange={e => setSearch(e.target.value)} placeholder="इकाई / जनपद खोजें" className={input} />
            <select value={item} onChange={e => setItem(e.target.value)} className={input}>
              <option value="">सभी मद</option>
              {items.map(i => <option key={i} value={i}>{i}</option>)}
            </select>
            <select value={status} onChange={e => setStatus(e.target.value)} className={input}>
              {FILTERS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
            <span className="text-xs text-slate-600">{shown.length} पंक्तियाँ</span>
          </div>
          <div className="max-h-96 overflow-auto border border-slate-200 rounded-lg">
            <table className="min-w-full text-xs">
              <thead className="bg-indigo-50 text-indigo-900 sticky top-0">
                <tr>{['जनपद', 'इकाई', 'मद', 'आपूर्ति', 'मात्रा', 'आपूर्ति तिथि', 'स्थापित', 'प्रदर्शन'].map(h => <th key={h} className="px-2 py-1.5 text-left">{h}</th>)}</tr>
              </thead>
              <tbody>
                {shown.slice(0, 500).map((r, i) => (
                  <tr key={i} className="border-t border-slate-100 align-top">
                    <td className="px-2 py-1">{r.district}</td>
                    <td className="px-2 py-1">{r.unit}</td>
                    <td className="px-2 py-1">{r.item}</td>
                    <td className="px-2 py-1">{r.supplied || '—'}</td>
                    <td className="px-2 py-1">{r.qty || '—'}</td>
                    <td className="px-2 py-1 whitespace-nowrap">{r.deliveryDate || '—'}</td>
                    <td className="px-2 py-1">{r.installed || '—'}</td>
                    <td className="px-2 py-1">{r.demo || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {shown.length > 500 && <div className="text-[11px] text-slate-500">पहली 500 पंक्तियाँ दिखाई गई हैं; पूरी सूची CSV में मिलेगी।</div>}
        </>
      )}
    </div>
  );
};
