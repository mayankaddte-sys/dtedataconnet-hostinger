import { ExtensionRequest, Requisition } from '../types/portal';
import { getEffectiveDeadline } from './demandStats';

export type RequisitionBucket = 'LIVE' | 'LAPSED' | 'ARCHIVED';

/** Lapsed only when the deadline, including approved extensions, has passed for every targeted unit. */
export function getRequisitionBucket(req: Requisition, extensions: ExtensionRequest[]): RequisitionBucket {
  if (req.status === 'ARCHIVED') return 'ARCHIVED';
  const now = Date.now();
  const open =
    new Date(req.deadline).getTime() >= now ||
    (req.targetUnitIds || []).some(id => new Date(getEffectiveDeadline(req, id, extensions)).getTime() >= now);
  return open ? 'LIVE' : 'LAPSED';
}
