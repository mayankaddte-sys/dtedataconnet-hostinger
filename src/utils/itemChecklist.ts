import { CustomFieldDefinition } from '../types/portal';

/** Status of one item of an "item checklist" field. */
export interface ChecklistRow {
  item: string;
  supplied: string;
  qty?: number | string;
  deliveryDate?: string;
  installed: string;
  demo: string;
}

/** Only this desk (आहरण एवं वितरण कार्य, भण्डार) may use the item checklist. */
export const ITEM_CHECKLIST_DESK_ID = 'desk-ddo-store';

export const YES = 'हाँ';
export const NO = 'नहीं';

export const CHECKLIST_COLUMNS: { key: keyof ChecklistRow; label: string }[] = [
  { key: 'item', label: 'मद / मशीन' },
  { key: 'supplied', label: 'आपूर्ति हुई' },
  { key: 'qty', label: 'मात्रा' },
  { key: 'deliveryDate', label: 'आपूर्ति तिथि' },
  { key: 'installed', label: 'स्थापित' },
  { key: 'demo', label: 'प्रदर्शन (Demo) दिया गया' }
];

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

/** Hindi message for the first unanswered item, or null when all is filled. */
export function checklistProblem(field: CustomFieldDefinition, value: unknown): string | null {
  const rows = (Array.isArray(value) ? value : []) as ChecklistRow[];
  const byItem = new Map(rows.map(r => [r.item, r]));
  for (const item of field.options || []) {
    const r = byItem.get(item);
    if (!r?.supplied) {
      if (field.required || r) return `"${item}" की आपूर्ति की स्थिति चुनें।`;
      continue;
    }
    if (r.supplied === YES && !(Number.isInteger(Number(r.qty)) && Number(r.qty) > 0)) return `"${item}" की प्राप्त मात्रा (1 या अधिक) भरें।`;
    if (r.supplied === YES && !r.deliveryDate) return `"${item}" की आपूर्ति तिथि भरें।`;
    if (r.supplied === YES && r.deliveryDate! > new Date().toLocaleDateString('en-CA')) return `"${item}" की आपूर्ति तिथि भविष्य की नहीं हो सकती।`;
    if (r.supplied === YES && !r.installed) return `"${item}" की स्थापना की स्थिति चुनें।`;
    if (r.installed === YES && !r.demo) return `"${item}" के प्रदर्शन की स्थिति चुनें।`;
  }
  return null;
}
