import {
  FieldUnit,
  PlacementCompany,
  PlacementSubmission,
  UserSession
} from '../types/portal';

/** Directorate users who may add / edit / close company drives. */
export const canManagePlacement = (u: UserSession | null | undefined): boolean =>
  !!u && (u.role === 'DIRECTORATE_ADMIN' || (u.role === 'DIRECTORATE_DESK' && u.deskId === 'desk-place'));

/** Is this ITI covered by the company's targeting? */
export const companyTargetsUnit = (c: PlacementCompany, unit: FieldUnit): boolean => {
  if (unit.type !== 'ITI') return false;
  if (c.targetScope === 'ALL') return true;
  if (c.targetScope === 'ZONES') return c.targetZones.includes(unit.zone);
  return c.targetUnitIds.includes(unit.id);
};

/** Companies this user is allowed to see. */
export const getScopedPlacementCompanies = (
  user: UserSession | null,
  companies: PlacementCompany[],
  fieldUnits: FieldUnit[]
): PlacementCompany[] => {
  if (!user) return [];
  if (user.role === 'DIRECTORATE_ADMIN' || user.role === 'DIRECTORATE_DESK') return companies;
  const unit = fieldUnits.find(u => u.id === user.fieldUnitId);
  if (!unit) return [];
  if (user.role === 'FIELD_ITI') return companies.filter(c => companyTargetsUnit(c, unit));
  // JD: any company that targets at least one ITI of the mandal
  const zoneItis = fieldUnits.filter(u => u.type === 'ITI' && u.zone === unit.zone);
  return companies.filter(c => zoneItis.some(i => companyTargetsUnit(c, i)));
};

/** ITIs a company is meant for (optionally limited to a mandal). */
export const getTargetItis = (
  c: PlacementCompany,
  fieldUnits: FieldUnit[],
  zone?: string
): FieldUnit[] =>
  fieldUnits.filter(u => companyTargetsUnit(c, u) && (!zone || u.zone === zone));

export const todayStr = (): string => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** Open drive is still accepting data (not closed, deadline not passed). */
export const isCompanyActive = (c: PlacementCompany): boolean =>
  c.status === 'OPEN' && (!c.dataDeadline || c.dataDeadline >= todayStr());

/**
 * Number that drives the blinking ★:
 *  - ITI: active drives meant for it with no data submitted yet
 *  - everyone else: active drives in their scope
 */
export const countPlacementAlerts = (
  user: UserSession | null,
  companies: PlacementCompany[],
  submissions: PlacementSubmission[],
  fieldUnits: FieldUnit[]
): number => {
  const scoped = getScopedPlacementCompanies(user, companies, fieldUnits).filter(isCompanyActive);
  if (user?.role === 'FIELD_ITI') {
    const done = new Set(submissions.filter(s => s.fieldUnitId === user.fieldUnitId).map(s => s.companyId));
    return scoped.filter(c => !done.has(c.id)).length;
  }
  return scoped.length;
};
