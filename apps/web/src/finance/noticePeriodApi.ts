import { request } from '../ops/opsApi';

export type VacatingNotice = {
  id: string;
  bookingId: string;
  residentId: string;
  residentName: string;
  submittedAt: string;
  receivedAt: string | null;
  intendedDepartureDate: string;
  noticePeriodDays: number;
  noticeCompletionDate: string;
  remainingDays: number;
  status: string;
  waiverReason: string | null;
  waivedBy: string | null;
  waivedAt: string | null;
  modificationRequestedAt: string | null;
  modificationReason: string | null;
  modifiedDepartureDate: string | null;
  withdrawalRequestedAt: string | null;
  withdrawalReason: string | null;
  enteredBy: string | null;
  enteredAt: string | null;
  offlineReason: string | null;
  createdAt: string;
  updatedAt: string;
};

export type VacatingNoticeList = {
  items: VacatingNotice[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
};

export type CheckoutSettlement = {
  bookingId: string;
  residentId: string;
  residentName: string;
  requiredNoticeDays: number;
  notice: VacatingNotice | null;
  deposit: {
    requiredAmount: string;
    collectedAmount: string;
    deductedAmount: string;
    refundedAmount: string;
    heldBalance: string;
    refundPayable: string;
  } | null;
  outstandingRent: string | null;
  financialSetupPending?: boolean;
};

export const noticeStatusLabels: Record<string, string> = {
  PENDING: 'Pending review',
  APPROVED: 'Approved',
  INSUFFICIENT_NOTICE: 'Insufficient notice',
  WAIVED: 'Waived by owner',
  WITHDRAWN: 'Withdrawn',
  COMPLETED: 'Completed',
};

export const noticeStatusColors: Record<string, string> = {
  PENDING: 'status-pending',
  APPROVED: 'status-approved',
  INSUFFICIENT_NOTICE: 'status-warning',
  WAIVED: 'status-waived',
  WITHDRAWN: 'status-withdrawn',
  COMPLETED: 'status-completed',
};

export const noticePeriodApi = {
  residentSubmit: (bookingId: string, intendedDepartureDate: string) =>
    request<VacatingNotice>('POST', `/bookings/${bookingId}/vacating-notice`, {
      intendedDepartureDate,
    }),

  residentList: () => request<{ items: VacatingNotice[] }>('GET', '/me/vacating-notices'),

  ownerList: (params?: {
    search?: string;
    status?: string;
    page?: number;
    limit?: number;
    upcoming?: boolean;
  }) => {
    const qs = new URLSearchParams();
    if (params?.search) qs.set('search', params.search);
    if (params?.status) qs.set('status', params.status);
    if (params?.page) qs.set('page', String(params.page));
    if (params?.limit) qs.set('limit', String(params.limit));
    if (params?.upcoming) qs.set('upcoming', 'true');
    return request<VacatingNoticeList>('GET', `/vacating-notices${qs.toString() ? `?${qs}` : ''}`);
  },

  ownerRead: (noticeId: string) => request<VacatingNotice>('GET', `/vacating-notices/${noticeId}`),

  ownerRecordOffline: (
    bookingId: string,
    body: { intendedDepartureDate: string; receivedAt: string; offlineReason?: string },
  ) => request<VacatingNotice>('POST', `/bookings/${bookingId}/vacating-notice/offline`, body),

  residentRequestModification: (noticeId: string, modifiedDepartureDate: string, reason: string) =>
    request<VacatingNotice>('PUT', `/vacating-notices/${noticeId}/modification`, {
      modifiedDepartureDate,
      reason,
    }),

  ownerApproveModification: (noticeId: string, reason?: string) =>
    request<VacatingNotice>('PUT', `/vacating-notices/${noticeId}/modification/approve`, {
      reason,
    }),

  residentRequestWithdrawal: (noticeId: string, reason: string) =>
    request<VacatingNotice>('PUT', `/vacating-notices/${noticeId}/withdrawal`, { reason }),

  ownerApproveWithdrawal: (noticeId: string, reason?: string) =>
    request<VacatingNotice>('PUT', `/vacating-notices/${noticeId}/withdrawal/approve`, { reason }),

  ownerWaive: (noticeId: string, reason: string) =>
    request<VacatingNotice>('PUT', `/vacating-notices/${noticeId}/waive`, { reason }),

  checkoutSettlement: (bookingId: string) =>
    request<CheckoutSettlement>('GET', `/bookings/${bookingId}/checkout-settlement`),
};

export function formatDateOnly(dateStr: string | null | undefined): string {
  if (!dateStr) return '—';
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return dateStr;
  const instant = new Date(dateStr);
  if (Number.isNaN(instant.getTime())) return '—';
  // Notice policy uses India calendar days; timestamps must show the same calendar.
  return new Date(instant.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

export function formatDateTimeLocal(dateStr: string): string {
  const d = new Date(dateStr);
  return d.toISOString().slice(0, 16);
}

export function getNoticeStatusColor(status: string): string {
  return noticeStatusColors[status] ?? '';
}
