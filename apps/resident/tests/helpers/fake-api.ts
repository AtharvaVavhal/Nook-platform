// TEST-ONLY synthetic contract server for the resident portal's browser regression tests. Synthetic data only; never shipped.
// It serves a built copy of the portal and a fake of the documented resident API on ONE origin, mirroring the real cookie and
// CSRF rules (HttpOnly session cookie, CSRF cookie rotated at every sign-in, double-submit check on logout).
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join } from 'node:path';

export interface LogEntry {
  method: string;
  path: string;
  status: number;
  /** For state-changing calls: did the X-CSRF-Token header match the CSRF cookie the browser held? null when no token was sent. */
  csrfMatchesCookie: boolean | null;
}
export interface Behavior {
  financialPending: boolean;
  /** 'no-cookie' = the code is accepted (200) but no session cookie is ever set, like a browser blocking the cookie. */
  verifyMode: 'ok' | 'no-cookie';
  /** The next GET /me answers this status once, then recovers (simulates a failed session initialisation). */
  meFailsOnce: number | null;
  dataset: 'normal' | 'long';
  resendAfterSeconds: number;
  onboardingRequired: boolean;
  missingOnboarding: boolean;
  onboardingFailsOnce: boolean;
  /** Photograph storage is down: an upload answers 503 PHOTO_STORAGE_UNAVAILABLE. */
  photoStorageDown?: boolean;
  /** Refuse to finish while details or contacts are unsaved, as the API does. Off by default: older tests jump straight to the last screens. */
  strictCompletion?: boolean;
  /** Management has verified the details: replacing an existing photograph needs a correction request. */
  photoReplaceLocked?: boolean;
  /**
   * Per-path answers for /me/... GET requests, so a test can stage any server state (a failed endpoint, a missing figure, an
   * inconsistent pair of answers) without a bespoke server. `status` defaults to 200; `data` is the response body's data.
   */
  overrides?: Record<string, { status?: number; data?: unknown }>;
  /** Hold a path's answer for this many milliseconds, so a test can look at the loading state. */
  delays?: Record<string, number>;
}
const MIME: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
};
const UUID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const IDS = {
  invoice: UUID(102),
  receipt: UUID(203),
  longInvoice: UUID(109),
  longReceipt: UUID(209),
};

function data(kind: 'normal' | 'long') {
  const long = kind === 'long';
  const invoice = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    number: long ? 'INV-2026-11-000000000000123456' : 'INV-1002',
    periodStart: '2026-10-01',
    periodEnd: '2026-10-31',
    issuedAt: '2026-10-01T04:00:00.000Z',
    dueDate: '2026-11-05',
    totalAmount: long ? '999999999.00' : '8000.00',
    paidAmount: '3000.00',
    outstandingAmount: long ? '876543209.50' : '5000.00',
    status: 'OVERDUE',
    ...over,
  });
  const payment = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    receiptNumber: `RCPT-${id}`,
    paidAt: '2026-11-02T10:15:00.000Z',
    amount: long ? '123456789.50' : '3000.00',
    method: 'UPI',
    reference: '****3210',
    status: 'COMPLETED',
    ...over,
  });
  const inv = invoice(long ? IDS.longInvoice : IDS.invoice);
  const pay = payment(long ? IDS.longReceipt : IDS.receipt);
  return {
    profile: {
      displayName: long ? 'Aarav Krishnamurthy-Venkataraghavan Subramanian-Iyer' : 'Asha Example',
      firstName: long ? 'Aarav-Krishnamurthy-Venkataraghavan' : 'Asha',
      lastName: 'Example',
      phone: '+91******4321',
      accountStatus: 'ACTIVE',
      residentStatus: 'ACTIVE',
      organizationName: long
        ? 'The Extraordinarily Long Named Residential Hostel and Paying Guest Accommodation Company Private Limited'
        : 'Example Hostel Co',
      memberSince: '2026-05-01T09:30:00.000Z',
    },
    stay: { status: 'NONE', current: null, upcoming: [], lastStay: null },
    rent: {
      totalInvoiced: inv.totalAmount,
      totalPaid: inv.paidAmount,
      outstanding: inv.outstandingAmount,
      overdue: inv.outstandingAmount,
      nextDueDate: null,
      status: 'OVERDUE',
      invoiceCount: 1,
    },
    invoice: inv,
    payment: pay,
    receipt: {
      receiptNumber: pay.receiptNumber,
      issuedBy: long
        ? 'The Extraordinarily Long Named Residential Hostel and Paying Guest Accommodation Company Private Limited'
        : 'Example Hostel Co',
      issuedTo: long ? 'Aarav Krishnamurthy-Venkataraghavan Subramanian-Iyer' : 'Asha Example',
      invoice: {
        number: inv.number,
        periodStart: inv.periodStart,
        periodEnd: inv.periodEnd,
        totalAmount: inv.totalAmount,
        paidAmount: inv.paidAmount,
        outstandingAmount: inv.outstandingAmount,
        status: 'OVERDUE',
      },
      payment: {
        id: pay.id,
        paidAt: pay.paidAt,
        amount: pay.amount,
        method: pay.method,
        reference: pay.reference,
        status: pay.status,
      },
      balanceAfterPayment: inv.outstandingAmount,
    },
  };
}

export async function startFakeApi(distDir: string) {
  const log: LogEntry[] = [];
  const behavior: Behavior = {
    financialPending: false,
    verifyMode: 'ok',
    meFailsOnce: null,
    dataset: 'normal',
    resendAfterSeconds: 2,
    onboardingRequired: false,
    missingOnboarding: false,
    onboardingFailsOnce: false,
  };
  const onboarding = {
    step: 0,
    version: 0,
    profileReview: null as string | null,
    profileIssue: null as string | null,
    profileReviewedAt: null as string | null,
    termsVersion: null as string | null,
    privacyVersion: null as string | null,
    acknowledgedAt: null as string | null,
    completedAt: null as string | null,
    noticeVersion: '2026-12-13',
  };
  const blankInformation = () => ({
    minor: false,
    details: null as Record<string, string> | null,
    detailsVerified: false,
    contacts: null as Record<string, unknown> | null,
    contactOnFile: null as { name: string | null; relation: string | null; phone: string } | null,
    contactsVerified: false,
    guardianAcknowledged: false,
    photo: {
      policy: 'OPTIONAL' as 'OFF' | 'OPTIONAL' | 'REQUIRED',
      present: false,
      updatedAt: null as string | null,
      guardianConsentRecorded: false,
    },
    openCorrections: [] as Array<{ section: string; requestedAt: string }>,
  });
  const information = blankInformation();
  const resetInformation = () => Object.assign(information, blankInformation());
  const photoRequests: Array<{ bytes: number }> = [];
  // A 1x1 JPEG: enough for the preview to decode.
  const TINY_JPEG = Buffer.from(
    '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
    'base64',
  );
  const session = { csrf: null as string | null };
  // One synthetic agreement; acceptance is recorded here so the screen can be driven end to end.
  const AGREEMENT_ID = '33333333-3333-4333-8333-333333333333';
  const agreement = {
    status: 'ISSUED' as 'ISSUED' | 'ACCEPTED',
    acceptedAt: null as string | null,
    acceptedName: null as string | null,
    accepts: [] as unknown[],
  };
  const cookiesOf = (req: http.IncomingMessage) =>
    Object.fromEntries(
      (req.headers.cookie ?? '')
        .split(';')
        .map((c) => c.trim().split('='))
        .filter((p) => p[0])
        .map(([k, ...v]) => [k, v.join('=')]),
    ) as Record<string, string>;
  const COOKIE = 'Path=/; HttpOnly; SameSite=Strict';

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (!url.pathname.startsWith('/api/v1/')) {
      let file = join(distDir, url.pathname === '/' ? 'index.html' : url.pathname);
      if (!existsSync(file) || statSync(file).isDirectory()) file = join(distDir, 'index.html');
      res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream' });
      return void res.end(readFileSync(file));
    }
    const p = url.pathname.slice('/api/v1'.length);
    const cookies = cookiesOf(req);
    let body = '';
    for await (const chunk of req) body += chunk;
    const entry: LogEntry = {
      method: req.method ?? 'GET',
      path: p + url.search,
      status: 0,
      csrfMatchesCookie: null,
    };
    const header = req.headers['x-csrf-token'];
    if (typeof header === 'string') entry.csrfMatchesCookie = header === cookies.nook_resident_csrf;
    const send = (
      status: number,
      payload: unknown,
      extra: Record<string, string | string[]> = {},
    ) => {
      entry.status = status;
      log.push(entry);
      res.writeHead(status, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        ...extra,
      });
      res.end(JSON.stringify(payload));
    };
    const d = data(behavior.dataset);

    if (p === '/resident-auth/csrf') {
      const token = cookies.nook_resident_csrf ?? randomBytes(12).toString('hex');
      return send(
        200,
        { data: { csrfToken: token } },
        { 'Set-Cookie': `nook_resident_csrf=${token}; ${COOKIE}` },
      );
    }
    if (p === '/resident-auth/otp/request' && req.method === 'POST')
      return send(200, {
        data: { requested: true, resendAfterSeconds: behavior.resendAfterSeconds },
      });
    if (p === '/resident-auth/otp/verify' && req.method === 'POST') {
      const { code } = JSON.parse(body || '{}') as { code?: string };
      if (code === '000000') return send(401, { code: 'INVALID_OR_EXPIRED_CODE' });
      if (behavior.verifyMode === 'no-cookie') return send(200, { data: { authenticated: true } });
      session.csrf = randomBytes(12).toString('hex'); // a fresh CSRF value with every sign-in, exactly like the real API
      return send(
        200,
        { data: { authenticated: true } },
        {
          'Set-Cookie': [
            `nook_resident_session=fake; ${COOKIE}`,
            `nook_resident_csrf=${session.csrf}; ${COOKIE}`,
          ],
        },
      );
    }
    if (p === '/resident-auth/logout' && req.method === 'POST') {
      if (!cookies.nook_resident_csrf || header !== cookies.nook_resident_csrf)
        return send(403, { code: 'INVALID_CSRF_TOKEN' });
      return send(
        200,
        { data: { loggedOut: true } },
        {
          'Set-Cookie': [
            `nook_resident_session=; ${COOKIE}; Max-Age=0`,
            `nook_resident_csrf=; ${COOKIE}; Max-Age=0`,
          ],
        },
      );
    }
    if (p.startsWith('/me')) {
      if (cookies.nook_resident_session !== 'fake') return send(401, { code: 'UNAUTHENTICATED' });
      const delay = behavior.delays?.[p];
      if (delay) await new Promise((r) => setTimeout(r, delay));
      const override = behavior.overrides?.[p];
      if (override && req.method === 'GET')
        return override.status && override.status !== 200
          ? send(override.status, { statusCode: override.status, message: 'x' })
          : send(200, { data: override.data });
      if (p === '/me' && behavior.meFailsOnce) {
        const s = behavior.meFailsOnce;
        behavior.meFailsOnce = null;
        return send(s, { statusCode: s, message: 'x' });
      }
      if (p === '/me')
        return send(200, {
          data: {
            ...d.profile,
            ...(behavior.financialPending ? { financialSetupPending: true } : {}),
            onboardingRequired: behavior.onboardingRequired && !onboarding.completedAt,
          },
        });
      if (p === '/me/onboarding' && req.method === 'GET')
        return send(200, {
          data: {
            state: onboarding,
            information,
            hostelName: d.profile.organizationName,
            profile: {
              firstName: d.profile.firstName,
              lastName: d.profile.lastName,
              phone: d.profile.phone,
              email: behavior.missingOnboarding ? null : 'asha@example.invalid',
              dateOfBirth: '2002-08-15',
              gender: 'Female',
              emergencyContactName: null,
              emergencyContactPhone: null,
            },
            accommodation: behavior.missingOnboarding
              ? null
              : {
                  property: 'Deccan Gymkhana',
                  floor: 'First floor',
                  room: '104',
                  bed: 'B2',
                  joiningDate: '2024-06-01T00:00:00+05:30',
                },
            finances: {
              monthlyRent: behavior.missingOnboarding ? null : '6500.50',
              nextDueDate: null,
              requiredDeposit: behavior.missingOnboarding ? null : '10000.00',
              previouslyCollectedDeposit: behavior.missingOnboarding ? null : '9000.00',
              depositUnderReview: false,
              outstandingRent: null,
              outstandingScope: 'NOT_RECORDED',
              asOf: '2026-12-05T12:00:00Z',
            },
          },
        });
      if (p === '/me/onboarding/photo-status' && req.method === 'GET') {
        const ph = information.photo;
        const status = ph.present
          ? 'PROVIDED'
          : ph.policy !== 'REQUIRED'
            ? 'NOT_REQUIRED'
            : information.minor && !ph.guardianConsentRecorded
              ? 'AWAITING_GUARDIAN_CONSENT'
              : 'MISSING';
        return send(200, {
          data: {
            policy: ph.policy,
            status,
            present: ph.present,
            updatedAt: ph.updatedAt,
            minor: information.minor,
            guardianConsentRecorded: ph.guardianConsentRecorded,
            replaceLocked: Boolean(behavior.photoReplaceLocked) && ph.present,
          },
        });
      }
      if (p === '/me/onboarding/photo' && req.method === 'GET') {
        if (!information.photo.present) return send(404, { code: 'NOT_FOUND' });
        entry.status = 200;
        log.push(entry);
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' });
        // Test fixture only: screenshots can serve a synthetic portrait instead of the 1-pixel image. The app's photo handling is not involved.
        const fixture = process.env.NOOK_RESIDENT_FIXTURE_PHOTO;
        return void res.end(fixture && existsSync(fixture) ? readFileSync(fixture) : TINY_JPEG);
      }
      if (p.startsWith('/me/onboarding/') && req.method !== 'GET') {
        if (!entry.csrfMatchesCookie) return send(403, { code: 'INVALID_CSRF_TOKEN' });
        if (behavior.onboardingFailsOnce) {
          behavior.onboardingFailsOnce = false;
          return send(503, { code: 'UNAVAILABLE' });
        }
        if (p === '/me/onboarding/photo' && req.method === 'PUT') {
          // Management must have recorded the guardian's consent for a minor; the resident cannot supply it.
          if (information.minor && !information.photo.guardianConsentRecorded)
            return send(409, { code: 'GUARDIAN_CONSENT_NOT_RECORDED' });
          if (behavior.photoStorageDown) return send(503, { code: 'PHOTO_STORAGE_UNAVAILABLE' });
          if (behavior.photoReplaceLocked && information.photo.present)
            return send(409, { code: 'SECTION_VERIFIED' });
          photoRequests.push({ bytes: body.length });
          information.photo.present = true;
          information.photo.updatedAt = new Date().toISOString();
          return send(200, { data: { uploaded: true } });
        }
        if (p === '/me/onboarding/photo' && req.method === 'DELETE') {
          if (information.photo.policy === 'REQUIRED')
            return send(409, { code: 'PHOTO_REQUIRED_BY_HOSTEL' });
          information.photo.present = false;
          return send(200, { data: { removed: true } });
        }
        if (p === '/me/onboarding/corrections') {
          const c = JSON.parse(body || '{}');
          information.openCorrections.push({
            section: c.section,
            requestedAt: new Date().toISOString(),
          });
          return send(201, { data: { requested: true } });
        }
        if (p === '/me/onboarding/guardian-acknowledgement') {
          if (!information.minor) return send(409, { code: 'NOT_A_MINOR' });
          information.guardianAcknowledged = true;
          return send(200, { data: { acknowledged: true } });
        }
        if (p === '/me/onboarding/details') {
          const c = JSON.parse(body || '{}');
          const dt = c.details ?? {};
          const issues: Array<{ field: string; code: string }> = [];
          for (const f of ['addressLine1', 'city', 'district', 'state'])
            if (!String(dt[f] ?? '').trim()) issues.push({ field: f, code: 'REQUIRED' });
          if (!/^[1-9][0-9]{5}$/.test(String(dt.pinCode ?? '').trim()))
            issues.push({
              field: 'pinCode',
              code: String(dt.pinCode ?? '') ? 'INVALID' : 'REQUIRED',
            });
          if (!['STUDENT', 'WORKING', 'OTHER'].includes(dt.occupation))
            issues.push({ field: 'occupation', code: 'REQUIRED' });
          if (dt.occupation === 'STUDENT')
            for (const f of ['institution', 'course', 'academicYear'])
              if (!String(dt[f] ?? '').trim()) issues.push({ field: f, code: 'REQUIRED' });
          if (dt.occupation === 'WORKING' && !String(dt.employer ?? '').trim())
            issues.push({ field: 'employer', code: 'REQUIRED' });
          if (issues.length) return send(400, { code: 'INVALID_PROFILE', issues });
          if (information.detailsVerified) return send(409, { code: 'SECTION_VERIFIED' });
          if (c.version !== onboarding.version) return send(409, { code: 'ONBOARDING_CHANGED' });
          information.details = dt;
          if (onboarding.step === 2) {
            onboarding.step = 3;
            onboarding.version++;
          }
          return send(200, { data: { saved: true } });
        }
        if (p === '/me/onboarding/contacts') {
          const c = JSON.parse(body || '{}');
          const ct = c.contacts ?? {};
          const issues: Array<{ field: string; code: string }> = [];
          const digits = (v: unknown) =>
            String(v ?? '')
              .replace(/\D/g, '')
              .slice(-10);
          if (information.minor && !ct.guardian)
            issues.push({ field: 'guardian', code: 'GUARDIAN_REQUIRED_FOR_MINOR' });
          if (!ct.sameAsGuardian && !ct.emergency)
            issues.push({ field: 'emergency', code: 'REQUIRED' });
          for (const k of ['guardian', 'emergency', 'extra'])
            if (ct[k] && digits(ct[k].phone) === '9876543210')
              issues.push({ field: `${k}.phone`, code: 'CONTACT_IS_SELF' });
          for (const k of ['guardian', 'emergency', 'extra'])
            if (ct[k] && !/^[6-9][0-9]{9}$/.test(digits(ct[k].phone)))
              issues.push({ field: `${k}.phone`, code: 'INVALID' });
          const held = information.contactOnFile;
          if (
            held &&
            ct.emergency &&
            !ct.sameAsGuardian &&
            digits(ct.emergency.phone) !== digits(held.phone)
          )
            issues.push({ field: 'emergency.phone', code: 'LOCKED_BY_MANAGEMENT' });
          if (issues.length) return send(400, { code: 'INVALID_PROFILE', issues });
          if (c.version !== onboarding.version) return send(409, { code: 'ONBOARDING_CHANGED' });
          information.contacts = ct;
          if (onboarding.step === 3) {
            onboarding.step = 4;
            onboarding.version++;
          }
          return send(200, { data: { saved: true } });
        }
      }
      if (p === '/me/onboarding' && req.method === 'PUT') {
        if (!entry.csrfMatchesCookie) return send(403, { code: 'INVALID_CSRF_TOKEN' });
        if (behavior.onboardingFailsOnce) {
          behavior.onboardingFailsOnce = false;
          return send(503, { code: 'UNAVAILABLE' });
        }
        const command = JSON.parse(body || '{}');
        if (command.version !== onboarding.version)
          return send(409, { code: 'ONBOARDING_CHANGED' });
        if (
          command.action === 'advance' &&
          command.step === onboarding.step + 1 &&
          ![2, 3].includes(command.step)
        )
          onboarding.step = command.step;
        else if (command.action === 'review-profile' && onboarding.step >= 1) {
          onboarding.step = Math.max(onboarding.step, 2);
          onboarding.profileReview = command.review;
          onboarding.profileIssue = command.issue ?? null;
          onboarding.profileReviewedAt = new Date().toISOString();
        } else if (
          command.action === 'complete' &&
          onboarding.step === 6 &&
          command.termsVersion === onboarding.noticeVersion &&
          command.privacyVersion === onboarding.noticeVersion
        ) {
          // Same order and shape as the API's completionIssues: details, contacts, then the photograph.
          const missing: Array<{ field: string; code: string }> = [];
          if (behavior.strictCompletion && !information.details)
            missing.push({ field: 'details', code: 'REQUIRED' });
          if (behavior.strictCompletion && !information.contacts)
            missing.push({ field: 'contacts', code: 'REQUIRED' });
          if (missing.length) return send(409, { code: 'ONBOARDING_INCOMPLETE', issues: missing });
          if (information.minor && !information.guardianAcknowledged)
            return send(409, { code: 'ONBOARDING_INCOMPLETE' });
          if (
            information.photo.policy === 'REQUIRED' &&
            !information.photo.present &&
            !information.minor
          )
            return send(409, {
              code: 'ONBOARDING_INCOMPLETE',
              issues: [{ field: 'photo', code: 'REQUIRED' }],
            });
          onboarding.step = 7;
          onboarding.termsVersion = command.termsVersion;
          onboarding.privacyVersion = command.privacyVersion;
          onboarding.acknowledgedAt = new Date().toISOString();
          onboarding.completedAt = onboarding.acknowledgedAt;
        } else return send(400, { code: 'INVALID_ONBOARDING' });
        onboarding.version++;
        return send(200, { data: onboarding });
      }
      if (p === '/me/agreements' && req.method === 'GET')
        return send(200, {
          data: [
            {
              id: AGREEMENT_ID,
              agreementNo: 1,
              status: agreement.status,
              title: 'Hostel stay agreement',
              issuedAt: '2026-12-09T05:00:00.000Z',
              acceptedAt: agreement.acceptedAt,
              supersededAt: null,
              current: true,
            },
          ],
        });
      if (p === `/me/agreements/${AGREEMENT_ID}` && req.method === 'GET')
        return send(200, {
          data: {
            id: AGREEMENT_ID,
            agreementNo: 1,
            status: agreement.status,
            title: 'Hostel stay agreement',
            clauses: ['You must be 18 or older.', 'Tell the hostel in advance before you leave.'],
            terms: {
              hostelName: 'Nalanda Girls PG',
              residentName: 'Asha Patil',
              propertyName: 'Nalanda Girls PG',
              roomLabel: '204',
              bedLabel: 'B2',
              startDate: '2026-12-01',
              endDate: null,
              monthlyRent: '8500.00',
              rentFromMonth: '2026-12',
              upcomingRent: [{ effectiveMonth: '2027-03', amount: '9000.00' }],
              securityDeposit: '17000.00',
              noticePeriodDays: 30,
            },
            issuedAt: '2026-12-09T05:00:00.000Z',
            acceptedAt: agreement.acceptedAt,
            acceptedName: agreement.acceptedName,
            supersededAt: null,
            documentSha256: 'a'.repeat(64),
            canAccept: agreement.status === 'ISSUED',
            cannotAcceptReason: null,
          },
        });
      if (p === `/me/agreements/${AGREEMENT_ID}/accept` && req.method === 'POST') {
        if (!entry.csrfMatchesCookie) return send(403, { code: 'INVALID_CSRF_TOKEN' });
        const parsed = JSON.parse(body || '{}') as { typedName?: string; confirm?: boolean };
        agreement.accepts.push(parsed);
        if (
          parsed.confirm !== true ||
          parsed.typedName?.replace(/\s+/g, ' ').trim().toLowerCase() !== 'asha patil'
        )
          return send(400, { code: 'AGREEMENT_NAME_MISMATCH' });
        agreement.status = 'ACCEPTED';
        agreement.acceptedAt = '2026-12-09T06:00:00.000Z';
        agreement.acceptedName = parsed.typedName;
        return send(201, {
          data: { id: AGREEMENT_ID, status: 'ACCEPTED', acceptedAt: agreement.acceptedAt },
        });
      }
      if (p === '/me/stay') return send(200, { data: d.stay });
      if (p === '/me/rent-summary')
        return send(200, {
          data: behavior.financialPending
            ? {
                financialSetupPending: true,
                totalInvoiced: null,
                totalPaid: null,
                outstanding: null,
                overdue: null,
                nextDueDate: null,
                status: 'PENDING',
                invoiceCount: 0,
              }
            : d.rent,
        });
      if (p === '/me/deposits')
        return send(200, {
          data: {
            items: [
              {
                id: UUID(301),
                bookingId: UUID(302),
                hostelName: 'Example Hostel Co',
                startDate: '2026-06-01',
                endDate: null,
                requiredAmount: '17000.00',
                collectedAmount: '17000.00',
                outstandingCollection: '0.00',
                heldBalance: '17000.00',
                deductedAmount: '0.00',
                refundedAmount: '0.00',
                settlementStatus: 'HELD',
                refundPayable: null,
                ledgerConsistent: true,
                transactions: [],
              },
            ],
          },
        });
      if (p === '/me/vacating-notices')
        return send(200, {
          data: { bookings: [{ id: UUID(302), hostelName: 'Example Hostel Co' }], items: [] },
        });
      const page = (items: unknown[]) => ({
        items,
        pagination: { page: 1, limit: 10, total: items.length, totalPages: 1 },
      });
      if (p === '/me/invoices')
        return send(200, { data: page(behavior.financialPending ? [] : [d.invoice]) });
      if (p === '/me/payments')
        return send(200, {
          data: page([{ ...d.payment, invoice: { id: d.invoice.id, number: d.invoice.number } }]),
        });
      if (p === `/me/invoices/${d.invoice.id}`)
        return send(200, { data: { ...d.invoice, payments: [d.payment] } });
      if (p === `/me/receipts/${d.payment.id}`) return send(200, { data: d.receipt });
    }
    return send(404, { message: 'Not Found' });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    log,
    behavior,
    agreement,
    onboarding,
    information,
    resetInformation,
    photoRequests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
