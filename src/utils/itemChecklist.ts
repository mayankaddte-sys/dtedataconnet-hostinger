import { CustomFieldDefinition } from '../types/portal';

/** This desk (आहरण एवं वितरण कार्य, भण्डार) starts with the machine list; others start blank. */
export const ITEM_CHECKLIST_DESK_ID = 'desk-ddo-store';

export const YES = 'हाँ';
export const NO = 'नहीं';

/** A column defined by the section. */
export interface ChecklistColumn {
  id: string;
  label: string;
  type: 'yesno' | 'text' | 'number' | 'date' | 'select';
  options?: string[];
  /** yes/no only: later columns open only when the answer is YES */
  gate?: boolean;
  optional?: boolean;
}

/** One item: its name plus a value per column id. */
export type ChecklistRow = { item: string } & Record<string, string>;

export const DEFAULT_COLUMNS: ChecklistColumn[] = [
  { id: 'supplied', label: 'आपूर्ति हुई', type: 'yesno', gate: true },
  { id: 'qty', label: 'मात्रा', type: 'number' },
  { id: 'deliveryDate', label: 'आपूर्ति तिथि', type: 'date' },
  { id: 'installed', label: 'स्थापित', type: 'yesno', gate: true },
  { id: 'demo', label: 'प्रदर्शन (Demo) दिया गया', type: 'yesno' }
];

export const columnsOf = (field: CustomFieldDefinition): ChecklistColumn[] =>
  field.checklistColumns ?? DEFAULT_COLUMNS;

/** A column is open only if every earlier "gate" column is answered YES. */
export const isOpen = (cols: ChecklistColumn[], index: number, row?: ChecklistRow) =>
  cols.slice(0, index).every(c => !(c.type === 'yesno' && c.gate) || row?.[c.id] === YES);

/** Machines / equipment listed in ITI_Compliance_Hindi.xlsx */
export const DEFAULT_CHECKLIST_ITEMS: string[] = [
  "SS and SC centre lathe (all geared) with minimum specification",
  "Radial drill",
  "SS and SC centre lathe (all geared) with specification as:",
  "Lathe tool room S.S. & S.C. (all geared type) with minimum specification as (With D.R.O. Z & Y Axis)",
  "Lathe S.S & S.C.(all geared type) with minimum specification as:",
  "Lathe S.S. & S.C. (All geared head stock) with minimum specification as:(With D.R.O. Z & Y Axis)",
  "Power saw machine – hydraulic feedsystem",
  "Working Condition of Diesel Engine – CRDI- 4 stroke Engine, Assembly with fault simulation board",
  "Cut section of 4/6 cylinder diesel enginewith moving condition to show momentum of internal parts",
  "Diesel Engine six Cylinder in runningcondition",
  "Diesel Engine – CRDI - 4 stroke",
  "Cylindrical grinder",
  "Horizontal Milling Machine with minimum specification as:",
  "Surface Grinding Machine with minimum specification as:",
  "Universal Milling machine with minimum specification as:",
  "Vertical Milling Machine with minimum specification as:",
  "Solar Training Kit/ Simulator",
  "Pneumatic Trainer Kit, each consisting of the following matching components and accessories:",
  "Pneumatic Workstation with 40 square mm aluminium profile legs, wooden work surface, and one pedestal drawer unit having 5 drawers, each with handles and individual locks, on metallic full panel drawer slide:",
  "Ice candy plant",
  "Package A/C",
  "VRF/VRV unit with two indoor units 2.5TR each and 5TR capacity out door unit complete with air cooled condenser,accessories and controls.",
  "Master Welding Booth with welding positioner",
  "Modern Welding Booth with welding positioner",
  "Ultrasonic testing machine with accessories and different probs",
  "Water cooled induction welding/ Brazing machine"
];

export const ITEM_CHECKLIST_DEFAULTS: Partial<CustomFieldDefinition> = {
  label: 'मशीन / उपकरण की स्थिति',
  helpText: 'प्रत्येक मद के लिए बताएँ: आपूर्ति हुई? स्थापित हुई? प्रदर्शन दिया गया?',
  options: DEFAULT_CHECKLIST_ITEMS
};

/** Hindi message for the first missing answer, or null when all is filled. */
export function checklistProblem(field: CustomFieldDefinition, value: unknown): string | null {
  const rows = (Array.isArray(value) ? value : []) as ChecklistRow[];
  const byItem = new Map(rows.map(r => [r.item, r]));
  const cols = columnsOf(field);
  for (const item of field.options || []) {
    const r = byItem.get(item);
    if (!r && !field.required) continue;
    for (let i = 0; i < cols.length; i++) {
      const c = cols[i];
      if (c.optional || !isOpen(cols, i, r)) continue;
      if (!String(r?.[c.id] ?? '').trim()) return `"${item}" में "${c.label}" भरें।`;
    }
  }
  return null;
}
