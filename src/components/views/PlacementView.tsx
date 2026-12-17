import React, { useEffect, useMemo, useState } from 'react';
import {
  FieldUnit,
  PlacementCompany,
  PlacementSubmission,
  UserSession
} from '../../types/portal';
import {
  deletePlacementCompany,
  getPlacementCompanies,
  getPlacementSubmissions,
  upsertPlacementCompany,
  upsertPlacementSubmission
} from '../../lib/storage';
import {
  canManagePlacement,
  getScopedPlacementCompanies,
  getTargetItis,
  isCompanyActive,
  todayStr
} from '../../utils/placementScope';
import {
  AlertCircle,
  ArrowLeft,
  Briefcase,
  Building2,
  CheckCircle2,
  Download,
  Loader2,
  Lock,
  Pencil,
  Plus,
  Save,
  Star,
  Trash2,
  Unlock
} from 'lucide-react';

/* ---------------------------------------------------------------- helpers */

const newId = (): string =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `p-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;

const MODE_LABEL: Record<string, string> = {
  CAMPUS: 'ऑन-कैंपस',
  POOL: 'पूल कैंपस',
  ONLINE: 'ऑनलाइन'
};

const inputCls =
  'w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-teal-500';

const fmtDate = (d?: string) => {
  if (!d) return '—';
  const x = new Date(d);
  return Number.isNaN(x.getTime()) ? d : x.toLocaleDateString('en-IN', { dateStyle: 'medium' });
};

const csvCell = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
const downloadCsv = (filename: string, rows: unknown[][]) => {
  const body = rows.map(r => r.map(csvCell).join(',')).join('\r\n');
  const blob = new Blob(['\uFEFF' + body], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
};

const sumCounts = (subs: PlacementSubmission[]) =>
  subs.reduce(
    (a, s) => ({
      appeared: a.appeared + s.traineesAppeared,
      offers: a.offers + s.offerLettersIssued
    }),
    { appeared: 0, offers: 0 }
  );

const Banner: React.FC<{ type: 'ok' | 'err'; text: string }> = ({ type, text }) => (
  <div
    className={`rounded-lg p-2.5 text-xs flex items-start gap-2 border ${
      type === 'ok'
        ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
        : 'bg-rose-50 border-rose-200 text-rose-700'
    }`}
  >
    {type === 'ok' ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertCircle className="w-4 h-4 shrink-0" />}
    <span>{text}</span>
  </div>
);

const StatBox: React.FC<{ label: string; value: number | string; tone?: string }> = ({ label, value, tone }) => (
  <div className={`rounded-xl border p-3 ${tone || 'bg-white border-slate-200'}`}>
    <div className="text-[10px] font-bold uppercase tracking-wide text-slate-500">{label}</div>
    <div className="text-xl font-extrabold text-slate-900">{value}</div>
  </div>
);

/* ------------------------------------------------- company add/edit form */

const blankCompany = (user: UserSession): PlacementCompany => ({
  id: newId(),
  companyName: '',
  sector: '',
  location: '',
  contactPerson: '',
  contactPhone: '',
  contactEmail: '',
  tradesRequired: [],
  vacancies: null,
  eligibility: '',
  salaryPackage: '',
  driveMode: 'CAMPUS',
  driveFrom: '',
  driveTo: '',
  dataDeadline: '',
  remarks: '',
  targetScope: 'ALL',
  targetZones: [],
  targetUnitIds: [],
  status: 'OPEN',
  createdBy: user.displayName
});

const Field: React.FC<{ label: string; children: React.ReactNode; wide?: boolean }> = ({ label, children, wide }) => (
  <label className={`block ${wide ? 'sm:col-span-2' : ''}`}>
    <span className="block text-[11px] font-bold text-slate-600 mb-1">{label}</span>
    {children}
  </label>
);

const CompanyForm: React.FC<{
  initial: PlacementCompany;
  fieldUnits: FieldUnit[];
  onCancel: () => void;
  onSaved: () => void;
}> = ({ initial, fieldUnits, onCancel, onSaved }) => {
  const [c, setC] = useState<PlacementCompany>(initial);
  const [tradesText, setTradesText] = useState(initial.tradesRequired.join(', '));
  const [unitSearch, setUnitSearch] = useState('');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');

  const zones = useMemo(
    () => Array.from(new Set(fieldUnits.filter(u => u.type === 'ITI').map(u => u.zone))).filter(Boolean).sort(),
    [fieldUnits]
  );
  const itis = useMemo(() => fieldUnits.filter(u => u.type === 'ITI'), [fieldUnits]);
  const shownItis = itis.filter(
    u =>
      !unitSearch ||
      u.name.toLowerCase().includes(unitSearch.toLowerCase()) ||
      u.district.toLowerCase().includes(unitSearch.toLowerCase())
  );

  const set = <K extends keyof PlacementCompany>(k: K, v: PlacementCompany[K]) => setC(p => ({ ...p, [k]: v }));
  const toggle = (arr: string[], v: string) => (arr.includes(v) ? arr.filter(x => x !== v) : [...arr, v]);

  const save = async () => {
    if (!c.companyName.trim()) return setErr('कंपनी का नाम आवश्यक है।');
    if (c.contactPhone.trim() && !/^\d{10}$/.test(c.contactPhone.trim())) return setErr('संपर्क नंबर 10 अंकों का होना चाहिए।');
    if (c.driveFrom && c.driveTo && c.driveTo < c.driveFrom) return setErr('ड्राइव की अंतिम तिथि प्रारंभ तिथि से पहले नहीं हो सकती।');
    if (c.targetScope === 'ZONES' && !c.targetZones.length) return setErr('कम से कम एक मण्डल चुनें।');
    if (c.targetScope === 'UNITS' && !c.targetUnitIds.length) return setErr('कम से कम एक आईटीआई चुनें।');
    setSaving(true);
    setErr('');
    try {
      await upsertPlacementCompany({
        ...c,
        companyName: c.companyName.trim(),
        tradesRequired: tradesText.split(',').map(t => t.trim()).filter(Boolean)
      });
      onSaved();
    } catch (e: any) {
      setErr(e?.message || 'सहेजा नहीं जा सका।');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="bg-white border border-teal-200 rounded-2xl p-4 sm:p-5 shadow-xs space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-extrabold text-slate-900 flex items-center gap-2">
          <Building2 className="w-4 h-4 text-teal-600" />
          {initial.createdAt ? 'कंपनी विवरण संशोधित करें' : 'कैंपस प्लेसमेंट हेतु इच्छुक कंपनी जोड़ें'}
        </h3>
        <button onClick={onCancel} className="text-xs font-bold text-slate-500 hover:text-slate-800">रद्द करें</button>
      </div>

      <div className="grid sm:grid-cols-2 gap-3">
        <Field label="कंपनी का नाम *" wide>
          <input className={inputCls} value={c.companyName} onChange={e => set('companyName', e.target.value)} />
        </Field>
        <Field label="सेक्टर / उद्योग">
          <input className={inputCls} value={c.sector} onChange={e => set('sector', e.target.value)} placeholder="Automobile, Electronics..." />
        </Field>
        <Field label="स्थान / प्लांट लोकेशन">
          <input className={inputCls} value={c.location} onChange={e => set('location', e.target.value)} />
        </Field>
        <Field label="संपर्क व्यक्ति (HR)">
          <input className={inputCls} value={c.contactPerson} onChange={e => set('contactPerson', e.target.value)} />
        </Field>
        <Field label="मोबाइल नंबर">
          <input className={inputCls} value={c.contactPhone} maxLength={10} onChange={e => set('contactPhone', e.target.value.replace(/\D/g, ''))} />
        </Field>
        <Field label="ईमेल">
          <input type="email" className={inputCls} value={c.contactEmail} onChange={e => set('contactEmail', e.target.value)} />
        </Field>
        <Field label="कुल रिक्तियाँ">
          <input
            className={inputCls}
            inputMode="numeric"
            value={c.vacancies ?? ''}
            onChange={e => set('vacancies', e.target.value === '' ? null : Number(e.target.value.replace(/\D/g, '')))}
          />
        </Field>
        <Field label="अपेक्षित ट्रेड (अल्पविराम से अलग करें)" wide>
          <input className={inputCls} value={tradesText} onChange={e => setTradesText(e.target.value)} placeholder="Fitter, Electrician, Welder, COPA" />
        </Field>
        <Field label="पात्रता / शर्तें" wide>
          <textarea rows={2} className={inputCls} value={c.eligibility} onChange={e => set('eligibility', e.target.value)} />
        </Field>
        <Field label="वेतन / पैकेज">
          <input className={inputCls} value={c.salaryPackage} onChange={e => set('salaryPackage', e.target.value)} placeholder="₹14,000 - 18,000 / माह" />
        </Field>
        <Field label="ड्राइव का प्रकार">
          <select className={inputCls} value={c.driveMode} onChange={e => set('driveMode', e.target.value as PlacementCompany['driveMode'])}>
            <option value="CAMPUS">ऑन-कैंपस</option>
            <option value="POOL">पूल कैंपस</option>
            <option value="ONLINE">ऑनलाइन</option>
          </select>
        </Field>
        <Field label="ड्राइव प्रारंभ तिथि">
          <input type="date" className={inputCls} value={c.driveFrom} onChange={e => set('driveFrom', e.target.value)} />
        </Field>
        <Field label="ड्राइव अंतिम तिथि">
          <input type="date" className={inputCls} value={c.driveTo} onChange={e => set('driveTo', e.target.value)} />
        </Field>
        <Field label="फील्ड से प्लेसमेंट डेटा भेजने की अंतिम तिथि">
          <input type="date" className={inputCls} value={c.dataDeadline} onChange={e => set('dataDeadline', e.target.value)} />
        </Field>
        <Field label="टिप्पणी" wide>
          <textarea rows={2} className={inputCls} value={c.remarks} onChange={e => set('remarks', e.target.value)} />
        </Field>
      </div>

      {/* targeting */}
      <div className="border border-slate-200 rounded-xl p-3 space-y-2 bg-slate-50">
        <div className="text-[11px] font-bold text-slate-700">किन आईटीआई को यह ड्राइव दिखे?</div>
        <div className="flex flex-wrap gap-3 text-xs font-semibold text-slate-700">
          {([
            ['ALL', 'सभी आईटीआई'],
            ['ZONES', 'चयनित मण्डल'],
            ['UNITS', 'चयनित आईटीआई']
          ] as const).map(([v, l]) => (
            <label key={v} className="flex items-center gap-1.5 cursor-pointer">
              <input type="radio" checked={c.targetScope === v} onChange={() => set('targetScope', v)} /> {l}
            </label>
          ))}
        </div>

        {c.targetScope === 'ZONES' && (
          <div className="flex flex-wrap gap-1.5">
            {zones.map(z => (
              <button
                key={z}
                type="button"
                onClick={() => set('targetZones', toggle(c.targetZones, z))}
                className={`px-2.5 py-1 rounded-full text-[11px] font-bold border ${
                  c.targetZones.includes(z) ? 'bg-teal-600 text-white border-teal-600' : 'bg-white text-slate-600 border-slate-300'
                }`}
              >
                {z}
              </button>
            ))}
          </div>
        )}

        {c.targetScope === 'UNITS' && (
          <div className="space-y-1.5">
            <input className={inputCls} placeholder="आईटीआई / जनपद खोजें..." value={unitSearch} onChange={e => setUnitSearch(e.target.value)} />
            <div className="text-[11px] text-slate-500">
              चयनित: <b>{c.targetUnitIds.length}</b>
              {shownItis.length > 0 && (
                <button
                  type="button"
                  className="ml-3 text-teal-700 font-bold"
                  onClick={() => set('targetUnitIds', Array.from(new Set([...c.targetUnitIds, ...shownItis.map(u => u.id)])))}
                >
                  दिखाए गए सभी चुनें
                </button>
              )}
              {c.targetUnitIds.length > 0 && (
                <button type="button" className="ml-3 text-rose-600 font-bold" onClick={() => set('targetUnitIds', [])}>
                  साफ़ करें
                </button>
              )}
            </div>
            <div className="max-h-44 overflow-y-auto border border-slate-200 rounded-md bg-white divide-y divide-slate-100">
              {shownItis.slice(0, 150).map(u => (
                <label key={u.id} className="flex items-center gap-2 px-2.5 py-1.5 text-xs cursor-pointer hover:bg-slate-50">
                  <input type="checkbox" checked={c.targetUnitIds.includes(u.id)} onChange={() => set('targetUnitIds', toggle(c.targetUnitIds, u.id))} />
                  <span className="font-semibold">{u.name}</span>
                  <span className="text-slate-400">{u.district}</span>
                </label>
              ))}
            </div>
          </div>
        )}
      </div>

      {err && <Banner type="err" text={err} />}
      <div className="flex justify-end gap-2">
        <button onClick={onCancel} className="px-4 py-2 text-xs font-bold rounded-lg border border-slate-300 text-slate-600">रद्द करें</button>
        <button
          onClick={save}
          disabled={saving}
          className="px-4 py-2 text-xs font-bold rounded-lg bg-teal-600 text-white flex items-center gap-1.5 disabled:opacity-60"
        >
          {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />} सहेजें
        </button>
      </div>
    </div>
  );
};

/* --------------------------------------------- read-only company summary */

const CompanyDetails: React.FC<{ c: PlacementCompany }> = ({ c }) => (
  <div className="grid sm:grid-cols-3 gap-x-4 gap-y-1.5 text-xs text-slate-700">
    <div><b>सेक्टर:</b> {c.sector || '—'}</div>
    <div><b>स्थान:</b> {c.location || '—'}</div>
    <div><b>रिक्तियाँ:</b> {c.vacancies ?? '—'}</div>
    <div><b>ट्रेड:</b> {c.tradesRequired.join(', ') || '—'}</div>
    <div><b>पैकेज:</b> {c.salaryPackage || '—'}</div>
    <div><b>प्रकार:</b> {MODE_LABEL[c.driveMode]}</div>
    <div><b>ड्राइव तिथि:</b> {fmtDate(c.driveFrom)}{c.driveTo ? ` – ${fmtDate(c.driveTo)}` : ''}</div>
    <div><b>डेटा अंतिम तिथि:</b> {fmtDate(c.dataDeadline)}</div>
    <div><b>संपर्क:</b> {[c.contactPerson, c.contactPhone, c.contactEmail].filter(Boolean).join(' • ') || '—'}</div>
    {c.eligibility && <div className="sm:col-span-3"><b>पात्रता:</b> {c.eligibility}</div>}
    {c.remarks && <div className="sm:col-span-3"><b>टिप्पणी:</b> {c.remarks}</div>}
  </div>
);

/* ------------------------------------------------ ITI-wise status report */

const CompanyReport: React.FC<{
  company: PlacementCompany;
  submissions: PlacementSubmission[];
  fieldUnits: FieldUnit[];
  zone?: string;
}> = ({ company, submissions, fieldUnits, zone }) => {
  const targets = getTargetItis(company, fieldUnits, zone);
  const subMap = new Map<string, PlacementSubmission>(
    submissions.filter(s => s.companyId === company.id).map(s => [s.fieldUnitId, s] as [string, PlacementSubmission])
  );
  const filled = targets.filter(t => subMap.has(t.id));
  const tot = sumCounts(filled.map(t => subMap.get(t.id)!));

  const exportCsv = () => {
    const rows: unknown[][] = [['कंपनी', 'मण्डल', 'जनपद', 'आईटीआई', 'डेटा स्थिति', 'कैंपस प्लेसमेंट तिथि', 'उपस्थित प्रशिक्षु', 'ऑफर लेटर जारी']];
    targets.forEach(t => {
      const s = subMap.get(t.id);
      rows.push(s
        ? [company.companyName, t.zone, t.district, t.name, 'प्राप्त', s.driveDate, s.traineesAppeared, s.offerLettersIssued]
        : [company.companyName, t.zone, t.district, t.name, 'लंबित', '', '', '']);
    });
    downloadCsv(`placement_${company.companyName.replace(/\s+/g, '_')}.csv`, rows);
  };

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <StatBox label="लक्षित आईटीआई" value={targets.length} />
        <StatBox label="डेटा प्राप्त" value={`${filled.length}/${targets.length}`} tone="bg-teal-50 border-teal-200" />
        <StatBox label="उपस्थित प्रशिक्षु" value={tot.appeared} />
        <StatBox label="ऑफर लेटर जारी" value={tot.offers} tone="bg-emerald-50 border-emerald-200" />
      </div>
      <div className="flex justify-end">
        <button onClick={exportCsv} className="px-3 py-1.5 text-xs font-bold rounded-lg border border-slate-300 text-slate-700 flex items-center gap-1.5">
          <Download className="w-3.5 h-3.5" /> Excel/CSV
        </button>
      </div>
      <div className="overflow-x-auto border border-slate-200 rounded-lg">
        <table className="min-w-full text-xs">
          <thead className="bg-slate-100 text-slate-700">
            <tr>
              {['आईटीआई', 'मण्डल', 'स्थिति', 'प्लेसमेंट तिथि', 'उपस्थित', 'ऑफर लेटर'].map(h => (
                <th key={h} className="px-2.5 py-2 text-left font-bold whitespace-nowrap">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {targets.map(t => {
              const s = subMap.get(t.id);
              return (
                <tr key={t.id} className="hover:bg-slate-50">
                  <td className="px-2.5 py-1.5 font-semibold">{t.name}</td>
                  <td className="px-2.5 py-1.5">{t.zone}</td>
                  <td className="px-2.5 py-1.5">
                    {s ? <span className="text-emerald-700 font-bold">प्राप्त</span> : <span className="text-rose-600 font-bold">लंबित</span>}
                  </td>
                  <td className="px-2.5 py-1.5">{s ? fmtDate(s.driveDate) : '—'}</td>
                  <td className="px-2.5 py-1.5">{s ? s.traineesAppeared : '—'}</td>
                  <td className="px-2.5 py-1.5">{s ? s.offerLettersIssued : '—'}</td>
                </tr>
              );
            })}
            {targets.length === 0 && (
              <tr><td colSpan={6} className="px-3 py-4 text-center text-slate-500">कोई लक्षित आईटीआई नहीं।</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};

/* -------------------------------------------------- ITI data-entry screen */

const ItiEntry: React.FC<{
  company: PlacementCompany;
  unit: FieldUnit;
  existing?: PlacementSubmission;
  currentUser: UserSession;
  onBack: () => void;
  onSaved: () => void;
}> = ({ company, unit, existing, currentUser, onBack, onSaved }) => {
  const [driveDate, setDriveDate] = useState(existing?.driveDate ?? '');
  const [appeared, setAppeared] = useState(existing ? String(existing.traineesAppeared) : '');
  const [offers, setOffers] = useState(existing ? String(existing.offerLettersIssued) : '');
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const locked = company.status === 'CLOSED';

  const save = async () => {
    if (!driveDate) return setMsg({ type: 'err', text: 'कैंपस प्लेसमेंट की तिथि भरें।' });
    if (driveDate > todayStr()) return setMsg({ type: 'err', text: 'कैंपस प्लेसमेंट की तिथि भविष्य की नहीं हो सकती।' });
    if (!/^\d+$/.test(appeared.trim())) return setMsg({ type: 'err', text: 'उपस्थित प्रशिक्षुओं की संख्या भरें।' });
    if (!/^\d+$/.test(offers.trim())) return setMsg({ type: 'err', text: 'जारी ऑफर लेटर की संख्या भरें (नहीं हुए तो 0)।' });
    if (Number(offers) > Number(appeared))
      return setMsg({ type: 'err', text: 'ऑफर लेटर की संख्या उपस्थित प्रशिक्षुओं से अधिक नहीं हो सकती।' });
    setSaving(true);
    try {
      await upsertPlacementSubmission({
        id: `${company.id}__${unit.id}`,
        companyId: company.id,
        fieldUnitId: unit.id,
        fieldUnitName: unit.name,
        zone: unit.zone,
        district: unit.district,
        driveDate,
        traineesAppeared: Number(appeared),
        offerLettersIssued: Number(offers),
        submittedBy: currentUser.displayName
      });
      setMsg({ type: 'ok', text: 'प्लेसमेंट डेटा सफलतापूर्वक सहेजा गया। आवश्यकता होने पर इसे पुनः संशोधित किया जा सकता है।' });
      onSaved();
    } catch (e: any) {
      setMsg({ type: 'err', text: e?.message || 'सहेजा नहीं जा सका।' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <button onClick={onBack} className="text-xs font-bold text-slate-600 flex items-center gap-1"><ArrowLeft className="w-3.5 h-3.5" /> सूची पर वापस</button>
      <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3">
        <h3 className="text-base font-extrabold text-slate-900">{company.companyName}</h3>
        <CompanyDetails c={company} />
      </div>

      {locked && <Banner type="err" text="यह ड्राइव निदेशालय द्वारा बंद कर दी गई है। डेटा संशोधित नहीं किया जा सकता।" />}

      <fieldset disabled={locked} className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3">
        <div className="text-sm font-extrabold text-slate-900">{unit.name} — प्लेसमेंट डेटा</div>
        <div className="grid sm:grid-cols-3 gap-3">
          <Field label="कैंपस प्लेसमेंट की तिथि *">
            <input type="date" max={todayStr()} className={inputCls} value={driveDate} onChange={e => setDriveDate(e.target.value)} />
          </Field>
          <Field label="उपस्थित प्रशिक्षुओं की संख्या *">
            <input className={inputCls} inputMode="numeric" value={appeared} onChange={e => setAppeared(e.target.value.replace(/\D/g, ''))} />
          </Field>
          <Field label="जारी ऑफर लेटर की संख्या *">
            <input className={inputCls} inputMode="numeric" value={offers} onChange={e => setOffers(e.target.value.replace(/\D/g, ''))} />
          </Field>
        </div>
        {msg && <Banner type={msg.type} text={msg.text} />}
        <div className="flex justify-end">
          <button onClick={save} disabled={saving || locked} className="px-5 py-2 text-xs font-bold rounded-lg bg-teal-600 text-white flex items-center gap-1.5 disabled:opacity-60">
            {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />} {existing ? 'अद्यतन करें' : 'सहेजें'}
          </button>
        </div>
      </fieldset>
    </div>
  );
};

/* ------------------------------------------------------------ main view */

interface PlacementViewProps {
  currentUser: UserSession;
  fieldUnits: FieldUnit[];
  onDataChanged?: () => void;
}

export const PlacementView: React.FC<PlacementViewProps> = ({ currentUser, fieldUnits, onDataChanged }) => {
  const [companies, setCompanies] = useState<PlacementCompany[]>([]);
  const [subs, setSubs] = useState<PlacementSubmission[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [editing, setEditing] = useState<PlacementCompany | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [filter, setFilter] = useState<'ACTIVE' | 'ALL'>('ACTIVE');

  const manager = canManagePlacement(currentUser);
  const isITI = currentUser.role === 'FIELD_ITI';
  const myUnit = fieldUnits.find(u => u.id === currentUser.fieldUnitId);

  const load = async () => {
    setLoadError('');
    try {
      const [c, s] = await Promise.all([
        getPlacementCompanies(),
        getPlacementSubmissions(isITI ? { fieldUnitId: currentUser.fieldUnitId } : {})
      ]);
      setCompanies(c);
      setSubs(s);
      window.dispatchEvent(new Event('placement-updated'));
      onDataChanged?.();
    } catch (e: any) {
      setLoadError(e?.message || 'डेटा लोड नहीं हो सका।');
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [currentUser.id]);

  const scoped = useMemo(
    () => getScopedPlacementCompanies(currentUser, companies, fieldUnits),
    [currentUser, companies, fieldUnits]
  );
  const visible = scoped.filter(c => filter === 'ALL' || isCompanyActive(c));
  const selected = scoped.find(c => c.id === selectedId) || null;
  const myZone = currentUser.role === 'FIELD_JD' ? fieldUnits.find(u => u.id === currentUser.fieldUnitId)?.zone : undefined;

  const toggleStatus = async (c: PlacementCompany) => {
    await upsertPlacementCompany({ ...c, status: c.status === 'OPEN' ? 'CLOSED' : 'OPEN' });
    load();
  };
  const remove = async (c: PlacementCompany) => {
    if (!window.confirm(`"${c.companyName}" तथा इससे जुड़ा समस्त प्लेसमेंट डेटा हटा दिया जाएगा। जारी रखें?`)) return;
    await deletePlacementCompany(c.id);
    if (selectedId === c.id) setSelectedId(null);
    load();
  };

  const overall = sumCounts(subs.filter(s => scoped.some(c => c.id === s.companyId) && (!myZone || s.zone === myZone)));

  if (loading) return <div className="flex items-center justify-center gap-2 py-10 text-slate-500 text-sm"><Loader2 className="w-4 h-4 animate-spin" /> लोड हो रहा है...</div>;

  if (isITI && selected && myUnit) {
    return (
      <ItiEntry
        key={selected.id}
        company={selected}
        unit={myUnit}
        existing={subs.find(s => s.companyId === selected.id && s.fieldUnitId === myUnit.id)}
        currentUser={currentUser}
        onBack={() => setSelectedId(null)}
        onSaved={load}
      />
    );
  }

  return (
    <div className="space-y-4">
      <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-xs flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="p-2.5 bg-teal-100 text-teal-700 rounded-xl"><Briefcase className="w-5 h-5" /></div>
          <div>
            <h2 className="text-base sm:text-lg font-extrabold text-slate-900 flex items-center gap-1.5">
              <Star className="w-4 h-4 text-amber-500 fill-amber-400" /> कैंपस प्लेसमेंट (Campus Placement)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {manager ? 'कैंपस ड्राइव हेतु इच्छुक कंपनियाँ जोड़ें एवं आईटीआई से प्लेसमेंट डेटा प्राप्त करें।'
                : isITI ? 'आपके संस्थान हेतु उपलब्ध कंपनियाँ — कंपनी चुनकर प्लेसमेंट डेटा भरें।'
                : 'अपने मण्डल/क्षेत्र की कंपनियाँ एवं आईटीआई-वार प्लेसमेंट स्थिति।'}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <select value={filter} onChange={e => setFilter(e.target.value as 'ACTIVE' | 'ALL')} className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white font-semibold">
            <option value="ACTIVE">सक्रिय ड्राइव</option>
            <option value="ALL">सभी ड्राइव</option>
          </select>
          {manager && !editing && (
            <button onClick={() => { setEditing(blankCompany(currentUser)); setSelectedId(null); }} className="px-3 py-2 text-xs font-bold rounded-lg bg-teal-600 text-white flex items-center gap-1.5">
              <Plus className="w-3.5 h-3.5" /> कंपनी जोड़ें
            </button>
          )}
        </div>
      </div>

      {loadError && (
        <div className="bg-rose-50 border border-rose-200 text-rose-700 rounded-xl p-3 text-xs flex items-start gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <div>{loadError}<div className="text-rose-600/80 mt-0.5">यदि यह पहली बार है, तो सर्वर पर <span className="font-mono">002_add_campus_placement.sql</span> चलाएँ।</div></div>
        </div>
      )}

      {editing && (
        <CompanyForm initial={editing} fieldUnits={fieldUnits} onCancel={() => setEditing(null)} onSaved={() => { setEditing(null); load(); }} />
      )}

      {!isITI && scoped.length > 0 && (
        <div className="grid grid-cols-3 gap-2">
          <StatBox label="कंपनियाँ" value={scoped.length} />
          <StatBox label="उपस्थित प्रशिक्षु" value={overall.appeared} />
          <StatBox label="ऑफर लेटर जारी" value={overall.offers} tone="bg-emerald-50 border-emerald-200" />
        </div>
      )}

      {visible.length === 0 && !editing && (
        <div className="bg-slate-50 border border-dashed border-slate-300 rounded-xl p-8 text-center text-sm text-slate-500">
          {manager ? 'अभी कोई कंपनी नहीं जोड़ी गई है। "कंपनी जोड़ें" पर क्लिक करें।' : 'अभी आपके लिए कोई कैंपस ड्राइव उपलब्ध नहीं है।'}
        </div>
      )}

      <div className="space-y-3">
        {visible.map(c => {
          const mine = isITI ? subs.find(s => s.companyId === c.id && s.fieldUnitId === currentUser.fieldUnitId) : undefined;
          const isSel = selectedId === c.id;
          const active = isCompanyActive(c);
          return (
            <div key={c.id} className={`bg-white border rounded-2xl p-4 shadow-xs space-y-3 ${isITI && !mine && active ? 'border-amber-300' : 'border-slate-200'}`}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-extrabold text-slate-900">{c.companyName}</span>
                    <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${c.status === 'CLOSED' ? 'bg-slate-200 text-slate-600' : active ? 'bg-emerald-100 text-emerald-700' : 'bg-rose-100 text-rose-700'}`}>
                      {c.status === 'CLOSED' ? 'बंद' : active ? 'खुली' : 'अंतिम तिथि समाप्त'}
                    </span>
                    {isITI && (mine
                      ? <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-teal-100 text-teal-700">डेटा भेजा गया</span>
                      : active && <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800">डेटा लंबित</span>)}
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    लक्ष्य: {c.targetScope === 'ALL' ? 'सभी आईटीआई' : c.targetScope === 'ZONES' ? `मण्डल: ${c.targetZones.join(', ')}` : `${c.targetUnitIds.length} चयनित आईटीआई`}
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  {isITI && myUnit && (
                    <button onClick={() => setSelectedId(c.id)} className="px-3 py-1.5 text-xs font-bold rounded-lg bg-teal-600 text-white">
                      {mine ? 'डेटा देखें / संशोधित करें' : 'प्लेसमेंट डेटा भरें'}
                    </button>
                  )}
                  {!isITI && (
                    <button onClick={() => setSelectedId(isSel ? null : c.id)} className="px-3 py-1.5 text-xs font-bold rounded-lg border border-slate-300 text-slate-700">
                      {isSel ? 'रिपोर्ट छिपाएँ' : 'आईटीआई-वार रिपोर्ट'}
                    </button>
                  )}
                  {manager && (
                    <>
                      <button title="संशोधित करें" onClick={() => { setEditing(c); setSelectedId(null); }} className="p-1.5 rounded-lg border border-slate-300 text-slate-600"><Pencil className="w-3.5 h-3.5" /></button>
                      <button title={c.status === 'OPEN' ? 'ड्राइव बंद करें' : 'पुनः खोलें'} onClick={() => toggleStatus(c)} className="p-1.5 rounded-lg border border-slate-300 text-slate-600">
                        {c.status === 'OPEN' ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
                      </button>
                      <button title="हटाएँ" onClick={() => remove(c)} className="p-1.5 rounded-lg border border-rose-300 text-rose-600"><Trash2 className="w-3.5 h-3.5" /></button>
                    </>
                  )}
                </div>
              </div>
              <CompanyDetails c={c} />
              {!isITI && isSel && <CompanyReport company={c} submissions={subs} fieldUnits={fieldUnits} zone={myZone} />}
            </div>
          );
        })}
      </div>
    </div>
  );
};
