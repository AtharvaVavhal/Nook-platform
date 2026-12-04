import { request } from '../ops/opsApi';
export type DepositReport = {
  totals: Record<string, string>;
  movements: Record<string, string | number>;
  items: {
    id: string;
    bookingId: string;
    residentId: string;
    residentName: string;
    hostelName: string;
    bedLabel: string;
    requiredAmount: string;
    collectedAmount: string;
    outstandingCollection: string;
    heldBalance: string;
    deductedAmount: string;
    refundedAmount: string;
    settlementStatus: string;
  }[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
};
export const depositStatusLabels: Record<string, string> = {
  NOT_REQUIRED: 'Not required',
  NOT_COLLECTED: 'Not collected',
  PARTIALLY_COLLECTED: 'Partly collected',
  HELD: 'Deposit held',
  REFUND_PENDING: 'Refund pending',
  SETTLED: 'Settled',
};
export const depositApi = {
  report: (q: { search: string; status: string; page: number; limit: number }) =>
    request<DepositReport>(
      'GET',
      `/deposits?${new URLSearchParams(Object.entries(q).map(([key, value]) => [key, String(value)]))}`,
    ),
};
