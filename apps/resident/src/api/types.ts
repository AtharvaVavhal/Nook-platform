/** Response shapes of the Phase 2 resident self-service API (docs/resident-portal/PHASE_2_RESIDENT_APIS.md). Money is a two-decimal string. */
export interface Page<T> {
  items: T[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

export interface Profile {
  financialSetupPending?: boolean;
  displayName: string;
  firstName: string;
  lastName: string;
  phone: string; // masked by the API
  accountStatus: string;
  residentStatus: string;
  organizationName: string;
  memberSince: string;
  serviceRestricted?: boolean;
  onboardingRequired?: boolean;
}

export interface OnboardingState {
  step: number;
  version: number;
  profileReview: string | null;
  profileIssue: string | null;
  profileReviewedAt: string | null;
  termsVersion: string | null;
  privacyVersion: string | null;
  acknowledgedAt: string | null;
  completedAt: string | null;
  noticeVersion: string;
}
export type OnboardingCommand =
  | { action: 'advance'; version: number; step: number }
  | { action: 'review-profile'; version: number; review: 'CONFIRMED' | 'REPORTED'; issue?: string }
  | { action: 'complete'; version: number; termsVersion: string; privacyVersion: string };
export type Occupation = 'STUDENT' | 'WORKING' | 'OTHER';
export interface ProfileDetails {
  addressLine1: string;
  addressLine2: string;
  city: string;
  district: string;
  state: string;
  pinCode: string;
  country: string;
  occupation: Occupation | '';
  institution: string;
  course: string;
  academicYear: string;
  employer: string;
  designation: string;
}
export interface ContactEntry {
  name: string;
  relation: string;
  phone: string;
}
export interface ContactsValue {
  guardian: ContactEntry | null;
  emergency: ContactEntry | null;
  sameAsGuardian: boolean;
  extra: ContactEntry | null;
}
export interface OnboardingInformation {
  minor: boolean;
  details: Partial<Record<keyof ProfileDetails, string | null>> | null;
  detailsVerified: boolean;
  contacts: ContactsValue | null;
  contactOnFile: { name: string | null; relation: string | null; phone: string } | null;
  contactsVerified: boolean;
  guardianAcknowledged: boolean;
  photo: {
    policy: 'OFF' | 'OPTIONAL' | 'REQUIRED';
    present: boolean;
    updatedAt: string | null;
    guardianConsentRecorded: boolean;
  };
  openCorrections: Array<{ section: string; requestedAt: string }>;
}
/** Where the resident's photograph stands: what My Profile and the dashboard act on. Same rule the owner portal uses. */
export interface PhotoStatus {
  policy: 'OFF' | 'OPTIONAL' | 'REQUIRED';
  status: 'PROVIDED' | 'MISSING' | 'AWAITING_GUARDIAN_CONSENT' | 'NOT_REQUIRED';
  present: boolean;
  updatedAt: string | null;
  minor: boolean;
  guardianConsentRecorded: boolean;
  /** Management has verified the details: replacing the photograph then needs a correction request. */
  replaceLocked: boolean;
}
export interface Onboarding {
  state: OnboardingState;
  hostelName: string;
  information: OnboardingInformation;
  profile: {
    firstName: string;
    lastName: string;
    phone: string;
    email: string | null;
    dateOfBirth: string | null;
    gender: string | null;
    emergencyContactName: string | null;
    emergencyContactPhone: string | null;
  };
  accommodation: {
    property: string;
    floor: string;
    room: string;
    bed: string;
    joiningDate: string;
  } | null;
  finances: {
    monthlyRent: string | null;
    nextDueDate: string | null;
    requiredDeposit: string | null;
    previouslyCollectedDeposit: string | null;
    depositUnderReview: boolean;
    outstandingRent: string | null;
    outstandingScope: 'ISSUED_INVOICES' | 'NOT_RECORDED';
    asOf: string;
  };
}

export type StayStatus = 'CURRENT' | 'UPCOMING' | 'COMPLETED' | 'NONE' | 'UNDER_REVIEW';
export interface CurrentStay {
  hostelName: string;
  organizationName: string;
  roomNumber: string;
  bedNumber: string;
  checkInDate: string;
  expectedCheckOutDate: string | null;
  monthlyRent: string | null;
  /** Scheduled rent changes; absent from an older API. */
  upcomingRent?: Array<{ effectiveMonth: string; amount: string }>;
  stayStatus: string;
}
export interface UpcomingStay {
  hostelName: string;
  roomNumber: string;
  bedNumber: string;
  startDate: string;
  endDate: string | null;
  monthlyRent: string | null;
  stage: string;
}
export interface Stay {
  status: StayStatus;
  current: CurrentStay | null;
  upcoming: UpcomingStay[];
  lastStay: { checkedOutAt: string } | null;
}

export interface RentSummary {
  historicalOutstanding?: string;
  historicalOutstandingAsOf?: string;
  historicalOutstandingScope?: string;
  financialSetupPending?: boolean;
  totalInvoiced: string | null;
  totalPaid: string | null;
  outstanding: string | null;
  overdue: string | null;
  nextDueDate: string | null;
  status: string;
  invoiceCount: number;
}

export interface Invoice {
  id: string;
  number: string;
  periodStart: string;
  periodEnd: string;
  issuedAt: string | null;
  dueDate: string;
  totalAmount: string;
  paidAmount: string;
  outstandingAmount: string;
  status: string;
}

export interface InvoicePayment {
  id: string;
  receiptNumber: string;
  paidAt: string;
  amount: string;
  method: string;
  reference: string | null;
  status: string;
}
export interface InvoiceDetail extends Invoice {
  payments: InvoicePayment[];
}
export interface Payment extends InvoicePayment {
  invoice: { id: string; number: string };
}

export interface Receipt {
  receiptNumber: string;
  issuedBy: string;
  issuedTo: string;
  invoice: {
    number: string;
    periodStart: string;
    periodEnd: string;
    totalAmount: string;
    paidAmount: string;
    outstandingAmount: string;
    status: string;
  };
  payment: {
    id: string;
    paidAt: string;
    amount: string;
    method: string;
    reference: string | null;
    status: string;
  };
  balanceAfterPayment: string;
}

export interface OtpRequested {
  requested: true;
  resendAfterSeconds: number;
}

export type NoticeStatus =
  | 'PENDING'
  | 'APPROVED'
  | 'INSUFFICIENT_NOTICE'
  | 'WAIVED'
  | 'WITHDRAWN'
  | 'COMPLETED';

export interface VacatingNotice {
  id: string;
  bookingId: string;
  hostelName: string;
  submittedAt: string;
  receivedAt: string | null;
  intendedDepartureDate: string;
  noticePeriodDays: number;
  noticeCompletionDate: string;
  remainingDays: number;
  status: NoticeStatus;
  waiverReason: string | null;
  modificationRequestedAt: string | null;
  modificationReason: string | null;
  modifiedDepartureDate: string | null;
  withdrawalRequestedAt: string | null;
  withdrawalReason: string | null;
}

export interface VacatingNoticeList {
  bookings: { id: string; hostelName: string }[];
  items: VacatingNotice[];
}

export interface ResidentDeposit {
  id: string;
  bookingId: string;
  hostelName: string;
  startDate: string;
  endDate: string | null;
  requiredAmount: string;
  collectedAmount: string;
  outstandingCollection: string;
  heldBalance: string;
  deductedAmount: string;
  refundedAmount: string;
  settlementStatus: string;
  refundPayable: string | null;
  /** True only when the server confirmed the totals against the transaction ledger. */
  ledgerConsistent?: boolean;
  transactions: {
    id: string;
    type: 'COLLECTION' | 'DEDUCTION' | 'REFUND';
    amount: string;
    recordedAt: string;
    transactionDate: string | null;
    opening: boolean;
    reversal: boolean;
    reversed: boolean;
    residentReason: string | null;
  }[];
}

export interface ResidentDepositList {
  items: ResidentDeposit[];
  financialSetupPending?: boolean;
}

/** An agreement as the signed-in resident sees it. Withdrawn agreements are never shown. */
export interface AgreementSummary {
  id: string;
  agreementNo: number;
  status: 'ISSUED' | 'ACCEPTED' | 'SUPERSEDED';
  title: string;
  issuedAt: string;
  acceptedAt: string | null;
  supersededAt: string | null;
  current: boolean;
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
export interface AgreementDetail {
  id: string;
  agreementNo: number;
  status: 'ISSUED' | 'ACCEPTED' | 'SUPERSEDED';
  title: string;
  clauses: string[];
  terms: AgreementTerms;
  issuedAt: string;
  acceptedAt: string | null;
  acceptedName: string | null;
  supersededAt: string | null;
  documentSha256: string;
  canAccept: boolean;
  cannotAcceptReason: 'GUARDIAN_WORKFLOW_REQUIRED' | 'HOSTEL_SERVICE_RESTRICTED' | null;
}
