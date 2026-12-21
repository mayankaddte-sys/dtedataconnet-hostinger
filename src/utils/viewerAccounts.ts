import { UserSession } from '../types/portal';

// Directorate officers who see the Director's view but cannot change data.
const officer = (code: string, displayName: string): UserSession => ({
  id: code.toLowerCase(),
  role: 'DIRECTORATE_ADMIN',
  displayName,
  code,
  email: '',
  department: 'प्रशिक्षण निदेशालय मुख्यालय'
});

export const VIEWER_ACCOUNTS: UserSession[] = [
  officer('DTE-ADDL1', 'अपर निदेशक - 1 (Additional Director)'),
  officer('DTE-ADDL2', 'अपर निदेशक - 2 (Additional Director)'),
  officer('DTE-JD', 'संयुक्त निदेशक, निदेशालय (Joint Director HQ)')
];

export const findViewerAccount = (identifier?: string): UserSession | undefined => {
  const q = (identifier || '').trim().toLowerCase();
  return VIEWER_ACCOUNTS.find(v => v.id === q);
};
