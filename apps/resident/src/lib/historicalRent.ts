import type { RentSummary } from '../api/types.js';
import { isZeroAmount } from './format.js';

/**
 * Whether the server supplied historical rent that is not provably zero. The figure comes from the hostel's earlier records,
 * is separate from Nook invoices and is never added to them.
 */
export function hasHistoricalRent(rent: RentSummary): boolean {
  return rent.historicalOutstanding !== undefined && !isZeroAmount(rent.historicalOutstanding);
}
