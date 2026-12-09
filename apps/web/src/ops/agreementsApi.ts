import { API_BASE, csrf } from '../apiConfig';
import { OpsApiError, request } from './opsApi';

// Staff client for resident agreements. The hostel is never sent: the server takes it from the session.
export interface Blocker {
  code: string;
  message: string;
}
export interface AgreementTerms {
  hostelName: string;
  residentName: string;
  propertyName: string;
  roomLabel: string;
  bedLabel: string;
  startDate: string;
  endDate: string | null;
  monthlyRent: string;
  rentFromMonth: string;
  upcomingRent: Array<{ effectiveMonth: string; amount: string }>;
  securityDeposit: string;
  noticePeriodDays: number;
}
export interface TrackerRow {
  bookingId: string;
  residentId: string;
  residentName: string;
  roomLabel: string | null;
  bedLabel: string | null;
  hasPortalAccount: boolean;
  state: 'NOT_ISSUED' | 'WAITING' | 'ACCEPTED';
  agreement: {
    id: string;
    agreementNo: number;
    status: string;
    issuedAt: string;
    acceptedAt: string | null;
  } | null;
  versions: number;
  blockers: Blocker[];
  needsReview: string[];
}
export interface Tracker {
  hasApprovedTemplate: boolean;
  summary: {
    total: number;
    accepted: number;
    waiting: number;
    notIssued: number;
    blocked: number;
    needsReview: number;
  };
  rows: TrackerRow[];
}
export interface Template {
  id: string;
  versionNo: number;
  title: string;
  clauses: string[];
  retentionMonths: number | null;
  status: 'DRAFT' | 'APPROVED' | 'RETIRED';
  approvedAt: string | null;
  approvedBy: string | null;
}
export interface Templates {
  templates: Template[];
  seed: { title: string; clauses: string[] };
}
export interface AgreementVersion {
  id: string;
  agreementNo: number;
  status: 'ISSUED' | 'ACCEPTED' | 'SUPERSEDED' | 'WITHDRAWN';
  wordingVersion: number;
  terms: AgreementTerms;
  issuedAt: string;
  issuedBy: string;
  acceptedAt: string | null;
  acceptedName: string | null;
  withdrawReason: string | null;
}
export interface BookingAgreements {
  agreements: AgreementVersion[];
  currentId: string | null;
  canIssue: boolean;
  blockers: Blocker[];
  needsReview: string[];
  template: { id: string; versionNo: number; title: string } | null;
}
export interface Preview {
  template: { id: string; versionNo: number; status: string; title: string; clauses: string[] };
  terms: AgreementTerms | null;
  blockers: Blocker[];
}

export const agreementsApi = {
  tracker: () => request<Tracker>('GET', '/agreements/tracker'),
  templates: () => request<Templates>('GET', '/agreements/templates'),
  createDraft: (source: 'seed' | 'current') =>
    request<Template>('POST', '/agreements/templates/draft', { source }),
  saveDraft: (
    id: string,
    body: { title: string; clauses: string[]; retentionMonths: number | null },
  ) => request<Template>('PUT', `/agreements/templates/${id}`, body),
  approve: (id: string) => request<Template>('POST', `/agreements/templates/${id}/approve`, {}),
  forBooking: (bookingId: string) =>
    request<BookingAgreements>('GET', `/agreements/booking/${bookingId}`),
  preview: (bookingId: string, templateId?: string) =>
    request<Preview>(
      'GET',
      `/agreements/preview?bookingId=${bookingId}${templateId ? `&templateId=${templateId}` : ''}`,
    ),
  issue: (bookingId: string, replacesAgreementId?: string) =>
    request<AgreementVersion>('POST', '/agreements/issue', {
      bookingId,
      ...(replacesAgreementId ? { replacesAgreementId } : {}),
    }),
  withdraw: (id: string, reason: string) =>
    request<AgreementVersion>('POST', `/agreements/${id}/withdraw`, { reason }),
  /** The stored PDF, fetched with the session; there is no public link to it. */
  async download(id: string, filename: string): Promise<void> {
    let response: Response;
    try {
      response = await csrf.request(`${API_BASE}/agreements/${id}/document`, { method: 'GET' });
    } catch {
      throw new OpsApiError('Could not reach the server. Check your connection and try again.', 0);
    }
    if (!response.ok)
      throw new OpsApiError('The document could not be downloaded.', response.status);
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  },
};
