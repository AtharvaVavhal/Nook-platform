import { request } from './opsApi';

export type DepositType = 'COLLECTION' | 'DEDUCTION' | 'REFUND';
export type DepositMethod = 'CASH' | 'UPI' | 'BANK_TRANSFER' | 'CHEQUE' | 'OTHER';
export type SettlementStatus =
  | 'NOT_COLLECTED'
  | 'PARTLY_COLLECTED'
  | 'HELD'
  | 'REFUND_PENDING'
  | 'SETTLED';

export interface DepositTransaction {
  id: string;
  type: DepositType;
  amount: string;
  reason: string | null;
  reference: string | null;
  method: DepositMethod | null;
  transactionDate: string | null;
  notes: string | null;
  openingEffectiveDate: string | null;
  reversesTransactionId: string | null;
  reversedByTransactionId: string | null;
  performerName: string;
  createdAt: string;
}

export interface DepositSummary {
  id: string;
  requiredAmount: string;
  collectedAmount: string;
  deductedAmount: string;
  refundedAmount: string;
  heldBalance: string;
  outstandingCollection: string;
}

export interface DepositView {
  bookingId: string;
  hostelName: string;
  residentName: string;
  bookingStatus: 'CONFIRMED' | 'CANCELLED';
  settlementStatus: SettlementStatus | null;
  collectionAllowed: boolean;
  deposit:
    | (DepositSummary & { ledgerConsistent: boolean; transactions: DepositTransaction[] })
    | null;
}

export interface ResidentDeposits {
  items: Array<{
    bookingId: string;
    startDate: string;
    endDate: string;
    bookingStatus: 'CONFIRMED' | 'CANCELLED';
    deposit: (DepositSummary & { settlementStatus: SettlementStatus }) | null;
  }>;
}

const keyed = (key: string) => ({ 'Idempotency-Key': key });

export const depositApi = {
  read: (bookingId: string) => request<DepositView>('GET', `/bookings/${bookingId}/deposit`),
  forResident: (residentId: string) =>
    request<ResidentDeposits>('GET', `/residents/${residentId}/deposits`),
  configure: (bookingId: string, requiredAmount: string) =>
    request<DepositSummary>('PUT', `/bookings/${bookingId}/deposit`, { requiredAmount }),
  post: (
    depositId: string,
    path: 'collections' | 'deductions' | 'refunds' | 'reversals' | 'opening-balance',
    body: Record<string, unknown>,
    key: string,
  ) => request<unknown>('POST', `/deposits/${depositId}/${path}`, body, keyed(key)),
};
