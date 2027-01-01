import { isDepositList } from '../lib/deposit.js';
import type { ApiClient } from './client.js';
import { ApiError } from './errors.js';
import type {
  Invoice,
  InvoiceDetail,
  Onboarding,
  OnboardingCommand,
  OnboardingState,
  OtpRequested,
  Page,
  Payment,
  PhotoStatus,
  Profile,
  Receipt,
  RentSummary,
  ResidentDepositList,
  Stay,
  VacatingNotice,
  VacatingNoticeList,
  ContactsValue,
  ProfileDetails,
  AgreementSummary,
  AgreementDetail,
} from './types.js';

/**
 * The complete list of API calls this app makes. Writes are limited to authentication, applicant registration,
 * notice requests and first-login progress/acknowledgement. No resident, admission, allocation or financial edits.
 */
export type JoinState = 'SIGNED_IN' | 'APPLICATION' | 'INACTIVE' | 'OTHER_HOSTEL' | 'CLOSED';
export interface Application {
  hostelName: string;
  phone: string;
  status: 'DRAFT' | 'SUBMITTED' | 'UNDER_REVIEW' | 'CORRECTION_REQUIRED' | 'APPROVED' | 'REJECTED';
  inRecords: boolean;
  details: Record<string, string>;
  note: string | null;
  version: number;
}

export function createResidentApi(client: ApiClient) {
  const paged = (path: string, page: number, limit: number) =>
    `${path}?page=${page}&limit=${limit}`;
  return {
    // The name shown above sign-in when the portal was opened from a hostel's QR link. Public, read-only.
    hostel: (publicId: string, signal?: AbortSignal) =>
      client.get<{ name: string; registration?: 'OPEN' | 'CLOSED' }>(
        `/resident-auth/hostels/${encodeURIComponent(publicId)}`,
        signal,
      ),
    requestOtp: (phoneE164: string) =>
      client.post<OtpRequested>(
        '/resident-auth/otp/request',
        { phone: phoneE164 },
        { authenticated: false },
      ),
    // The API issues a fresh CSRF value at every sign-in and drops it at sign-out, so a token cached from one session must never be
    // carried into the next: it is forgotten at each boundary and fetched again when it is next needed.
    verifyOtp: async (phoneE164: string, code: string) => {
      const result = await client.post<{ authenticated: true }>(
        '/resident-auth/otp/verify',
        { phone: phoneE164, code },
        { authenticated: false },
      );
      client.clearCsrf();
      return result;
    },
    logout: async () => {
      const result = await client.post<{ loggedOut: true }>('/resident-auth/logout', undefined, {
        csrf: true,
      });
      client.clearCsrf();
      return result;
    },

    // Joining a hostel. These use the applicant's own session, which reaches no resident data.
    joinCode: (hostel: string, phone: string) =>
      client.post<OtpRequested>(
        '/resident-auth/registration/otp/request',
        { hostel, phone },
        { authenticated: false },
      ),
    joinVerify: async (hostel: string, phone: string, code: string) => {
      const result = await client.post<{ state: JoinState }>(
        '/resident-auth/registration/otp/verify',
        { hostel, phone, code },
        { authenticated: false },
      );
      client.clearCsrf();
      return result;
    },
    application: () =>
      client.get<Application>('/resident-auth/registration/application', undefined, {
        authenticated: false,
      }),
    saveApplication: (details: Record<string, string>, version: number) =>
      client.put<Application>(
        '/resident-auth/registration/application',
        { details, version },
        { authenticated: false, csrf: true },
      ),
    submitApplication: (version: number) =>
      client.post<Application>(
        '/resident-auth/registration/application/submit',
        { version },
        { authenticated: false, csrf: true },
      ),
    endApplication: async () => {
      await client.post<{ ended: true }>('/resident-auth/registration/end', undefined, {
        authenticated: false,
        csrf: true,
      });
      client.clearCsrf();
    },

    profile: (signal?: AbortSignal) => client.get<Profile>('/me', signal),
    onboarding: (signal?: AbortSignal) => client.get<Onboarding>('/me/onboarding', signal),
    saveOnboarding: (command: OnboardingCommand) =>
      client.put<OnboardingState>('/me/onboarding', command, { csrf: true }),
    saveDetails: (version: number, details: ProfileDetails) =>
      client.put<{ saved: true }>('/me/onboarding/details', { version, details }, { csrf: true }),
    saveContacts: (version: number, contacts: ContactsValue) =>
      client.put<{ saved: true }>('/me/onboarding/contacts', { version, contacts }, { csrf: true }),
    acknowledgeAsGuardian: () =>
      client.post<{ acknowledged: true }>('/me/onboarding/guardian-acknowledgement', undefined, {
        csrf: true,
      }),
    requestCorrection: (section: 'DETAILS' | 'CONTACTS' | 'PHOTO', message: string) =>
      client.post<{ requested: true }>(
        '/me/onboarding/corrections',
        { section, message },
        { csrf: true },
      ),
    uploadPhoto: (image: Blob) =>
      client.putBytes<{ uploaded: true }>('/me/onboarding/photo', image, { csrf: true }),
    removePhoto: () => client.del<{ removed: boolean }>('/me/onboarding/photo', { csrf: true }),
    photo: (signal?: AbortSignal) => client.getBlob('/me/onboarding/photo', signal),
    photoStatus: (signal?: AbortSignal) =>
      client.get<PhotoStatus>('/me/onboarding/photo-status', signal),
    agreements: (signal?: AbortSignal) => client.get<AgreementSummary[]>('/me/agreements', signal),
    agreement: (id: string, signal?: AbortSignal) =>
      client.get<AgreementDetail>(`/me/agreements/${encodeURIComponent(id)}`, signal),
    agreementPdf: (id: string, signal?: AbortSignal) =>
      client.getBlob(`/me/agreements/${encodeURIComponent(id)}/document`, signal),
    acceptAgreement: (id: string, typedName: string) =>
      client.post<{ id: string; status: string; acceptedAt: string | null }>(
        `/me/agreements/${encodeURIComponent(id)}/accept`,
        { typedName, confirm: true },
        { csrf: true },
      ),
    stay: (signal?: AbortSignal) => client.get<Stay>('/me/stay', signal),
    rentSummary: (signal?: AbortSignal) => client.get<RentSummary>('/me/rent-summary', signal),
    invoices: (page: number, limit: number, signal?: AbortSignal) =>
      client.get<Page<Invoice>>(paged('/me/invoices', page, limit), signal),
    invoice: (id: string, signal?: AbortSignal) =>
      client.get<InvoiceDetail>(`/me/invoices/${encodeURIComponent(id)}`, signal),
    payments: (page: number, limit: number, signal?: AbortSignal) =>
      client.get<Page<Payment>>(paged('/me/payments', page, limit), signal),
    receipt: (paymentId: string, signal?: AbortSignal) =>
      client.get<Receipt>(`/me/receipts/${encodeURIComponent(paymentId)}`, signal),
    deposits: async (signal?: AbortSignal) => {
      const list = await client.get<ResidentDepositList>('/me/deposits', signal);
      if (!isDepositList(list)) throw new ApiError('unexpected', 200);
      return list;
    },
    vacatingNotices: (signal?: AbortSignal) =>
      client.get<VacatingNoticeList>('/me/vacating-notices', signal),
    submitVacatingNotice: (
      bookingId: string,
      intendedDepartureDate: string,
      signal?: AbortSignal,
    ) =>
      client.post<VacatingNotice>(
        `/me/vacating-notices/${encodeURIComponent(bookingId)}`,
        { intendedDepartureDate },
        { csrf: true, ...(signal ? { signal } : {}) },
      ),
    requestNoticeModification: (
      noticeId: string,
      modifiedDepartureDate: string,
      reason: string,
      signal?: AbortSignal,
    ) =>
      client.put<VacatingNotice>(
        `/me/vacating-notices/${encodeURIComponent(noticeId)}/modification`,
        { modifiedDepartureDate, reason },
        { csrf: true, ...(signal ? { signal } : {}) },
      ),
    requestNoticeWithdrawal: (noticeId: string, reason: string, signal?: AbortSignal) =>
      client.put<VacatingNotice>(
        `/me/vacating-notices/${encodeURIComponent(noticeId)}/withdrawal`,
        { reason },
        { csrf: true, ...(signal ? { signal } : {}) },
      ),
  };
}

export type ResidentApi = ReturnType<typeof createResidentApi>;
