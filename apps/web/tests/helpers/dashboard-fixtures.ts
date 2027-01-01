// A synthetic hostel for the dashboard tests and screenshots. Every name and amount is invented.
import type { Api } from './browser';

export const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const LAKE = id(1);
export const HILL = id(2);
export const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(
  new Date(),
);
export const day = (offset: number) =>
  new Date(Date.parse(`${TODAY}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
const MONTH = TODAY.slice(0, 7);

export type Stage =
  | 'pending'
  | 'no-invoices'
  | 'partial'
  | 'outstanding'
  | 'full'
  | 'paid'
  | 'quiet';

export interface World {
  role: 'OWNER' | 'PROPERTY_MANAGER';
  stage: Stage;
  /** 'money': figures missing from a successful answer. 'page': the request fails. 'setup': the tracker fails. */
  broken: 'money' | 'page' | 'setup' | null;
  longAmounts: boolean;
  /** Active stays with an inconsistent bed history. */
  review: number;
  /** Setup counts the dashboard answer claims, when they differ from the list's own. */
  dashboardCoverage?: { eligible: number; completed: number; pending: number };
}
export const world = (): World => ({
  role: 'OWNER',
  stage: 'partial',
  broken: null,
  longAmounts: false,
  review: 0,
});

const NAMES = ['Asha Rao', 'Kabir Shah', 'Meera Iyer', 'Vikram Nair', 'Sana Khan', 'Rohan Das'];
const place = (n: number) => ({
  bedId: id(300 + n),
  bedLabel: n % 2 ? 'B' : 'A',
  roomLabel: String(101 + n),
  floorLabel: n < 3 ? 'Ground floor' : 'First floor',
});
const person = (n: number) => ({
  residentId: id(100 + n),
  residentName: NAMES[n % NAMES.length]!,
  bookingId: id(200 + n),
});
export const PENDING = [0, 1, 2, 3].map((n) => ({
  ...person(n),
  propertyName: 'Lakeview Residency',
  floorLabel: place(n).floorLabel,
  roomLabel: place(n).roomLabel,
  bedLabel: place(n).bedLabel,
  setupStatus: 'PENDING',
  monthlyRent: null,
  billingFromMonth: null,
  rentDueDay: null,
}));

const coverageOf = (stage: Stage) =>
  stage === 'pending'
    ? { eligible: 10, completed: 0, pending: 10 }
    : stage === 'full' || stage === 'quiet'
      ? { eligible: 10, completed: 10, pending: 0 }
      : { eligible: 10, completed: 6, pending: 4 };

const coverageFor = (w: World, propertyId: string) =>
  propertyId === HILL ? { eligible: 0, completed: 0, pending: 0 } : coverageOf(w.stage);

function figures(w: World) {
  const big = w.longAmounts;
  const issued = w.stage === 'pending' || w.stage === 'no-invoices' ? 0 : 14;
  const owed = issued && w.stage !== 'paid' && w.stage !== 'quiet';
  const overdue = owed && w.stage !== 'outstanding';
  const amount = (value: string, huge: string) => (issued ? (big ? huge : value) : '0.00');
  return {
    invoiceCount: issued,
    invoiced: amount('80000.00', '12345678901.50'),
    collected: amount('62500.00', '11234567890.00'),
    monthUnpaid: owed ? (big ? '1111111011.50' : '17500.00') : '0.00',
    outstanding: owed ? (big ? '98765432109.75' : '77500.00') : '0.00',
    overdueAmount: overdue ? (big ? '87654321098.25' : '32000.00') : '0.00',
    overdueCount: overdue ? 4 : 0,
    notDue: owed ? (big ? '1111111011.50' : overdue ? '45500.00' : '77500.00') : '0.00',
  };
}

function dashboard(w: World, propertyId: string) {
  const lake = propertyId === LAKE;
  const quiet = w.stage === 'quiet' || !lake;
  const f = figures(lake ? w : { ...w, stage: 'no-invoices' });
  const full = {
    property: {
      id: propertyId,
      code: 'P',
      name: lake ? 'Lakeview Residency' : 'Hillside House',
    },
    asOf: new Date().toISOString(),
    today: TODAY,
    month: MONTH,
    days: 30,
    windows: {
      upcoming: { from: TODAY, toExclusive: day(30) },
      recent: { from: day(-29), to: TODAY },
    },
    access: {
      tenants: true,
      upcomingCheckIns: true,
      recentAdmissions: true,
      bookings: true,
      finance: true,
      activity: true,
    },
    inventory: lake
      ? {
          rooms: 6,
          beds: 12,
          occupiedBeds: 10,
          availableBeds: 2 - (quiet ? 0 : 1),
          outOfServiceBeds: quiet ? 0 : 1,
          bookableBeds: 1,
          occupancyPercent: 83.3,
          byFloor: [
            ['Ground floor', 6, 5, 1, 0],
            ['First floor', 6, 5, 0, quiet ? 0 : 1],
          ].map(([label, beds, occupiedBeds, availableBeds, outOfServiceBeds], n) => ({
            floorId: id(50 + n),
            label,
            ordinal: n,
            beds,
            occupiedBeds,
            availableBeds,
            outOfServiceBeds,
          })),
          anomalies: { occupiedOutOfService: 0, stayNeedsReview: w.review },
        }
      : {
          rooms: 0,
          beds: 0,
          occupiedBeds: 0,
          availableBeds: 0,
          outOfServiceBeds: 0,
          bookableBeds: 0,
          occupancyPercent: 0,
          byFloor: [],
          anomalies: { occupiedOutOfService: 0, stayNeedsReview: 0 },
        },
    tenants: {
      activeTenants: lake ? 10 : 0,
      upcomingCheckIns: quiet
        ? { count: 0, items: [] }
        : {
            count: 1,
            items: [
              {
                ...person(4),
                ...place(4),
                startDate: day(2),
                endDate: day(200),
                admissionStatus: 'NONE',
              },
            ],
          },
      upcomingCheckOuts: { count: 0, items: [] },
      pastEndDate: { count: 0, items: [] },
      recentAdmissions: [],
      recentDepartures: [],
    },
    bookings: {
      confirmedUpcoming: { count: quiet ? 0 : 1, items: [] },
      committedBeds: quiet ? 0 : 1,
      recent: [],
    },
    activity: [],
    setupCoverage: w.role === 'OWNER' ? (w.dashboardCoverage ?? coverageFor(w, propertyId)) : null,
    departures: quiet
      ? { count: 0, items: [] }
      : {
          count: 2,
          items: [
            {
              noticeId: id(400),
              ...person(1),
              ...place(1),
              departureDate: day(9),
              status: 'APPROVED',
              changeRequested: true,
              withdrawalRequested: false,
            },
            {
              noticeId: id(401),
              ...person(2),
              ...place(2),
              departureDate: day(16),
              status: 'WAIVED',
              changeRequested: false,
              withdrawalRequested: false,
            },
          ],
        },
    noticesToDecide: quiet
      ? { count: 0, items: [] }
      : {
          count: 2,
          items: [
            {
              noticeId: id(402),
              ...person(3),
              ...place(3),
              departureDate: day(6),
              reasons: ['SHORT_NOTICE'],
              requestedDepartureDate: null,
            },
            {
              noticeId: id(400),
              ...person(1),
              ...place(1),
              departureDate: day(9),
              reasons: ['CHANGE_REQUESTED'],
              requestedDepartureDate: day(20),
            },
          ],
        },
    finance: {
      invoiceCount: f.invoiceCount,
      invoiced: f.invoiced,
      collected: f.collected,
      monthUnpaid: f.monthUnpaid,
      outstanding: f.outstanding,
      overdue: { count: f.overdueCount, amount: f.overdueAmount },
      pendingPayments: { count: f.notDue === '0.00' ? 0 : 6, amount: f.notDue },
      recentPayments:
        f.invoiceCount === 0
          ? []
          : [
              {
                paymentId: id(500),
                invoiceId: id(600),
                invoiceNumber: 'INV-2026-0088',
                residentId: id(100),
                residentName: 'Asha Rao',
                amount: '8000.00',
                method: 'UPI',
                receivedAt: `${day(-1)}T06:00:00.000Z`,
                reversed: false,
              },
            ],
      unattributed: null,
    },
  };
  if (w.broken === 'money') {
    const { setupCoverage, ...rest } = full;
    void setupCoverage;
    return { ...rest, finance: { recentPayments: [], unattributed: null } };
  }
  return full;
}

export function dashboardApi(state: () => World): Api {
  return ({ path }) => {
    const w = state();
    const url = new URL(path, 'http://test');
    if (url.pathname === '/auth/me')
      return {
        body: {
          data: {
            user: {
              id: 'u',
              displayName: 'Test User',
              organization: { id: 'o', name: 'Test Hostel' },
              role: w.role,
              passwordChangeRequired: false,
            },
          },
        },
      };
    if (url.pathname === '/properties')
      return {
        body: {
          data: [
            { id: LAKE, code: 'L', name: 'Lakeview Residency', archivedAt: null },
            { id: HILL, code: 'H', name: 'Hillside House', archivedAt: null },
          ],
        },
      };
    const match = /^\/properties\/([^/]+)\/dashboard$/.exec(url.pathname);
    if (match) {
      if (w.broken === 'page') return { status: 500, body: { message: 'Synthetic failure' } };
      return { body: { data: dashboard(w, match[1]!) } };
    }
    if (/^\/properties\/[^/]+\/floors$/.test(url.pathname)) return { body: { data: [] } };
    if (url.pathname === '/residents/financial-setup') {
      if (w.role !== 'OWNER') return { status: 403, body: { message: 'Forbidden' } };
      if (w.broken === 'setup') return { status: 500, body: { message: 'Synthetic failure' } };
      const summary = coverageFor(w, url.searchParams.get('propertyId') ?? LAKE);
      const items = summary.pending ? PENDING.slice(0, summary.pending) : [];
      return {
        body: {
          summary: {
            ...summary,
            readinessPercent: summary.eligible ? (summary.completed / summary.eligible) * 100 : 0,
          },
          items,
          total: items.length,
          page: 1,
          limit: 20,
          totalPages: 1,
        },
      };
    }
    if (url.pathname === '/finance/outstanding') {
      const f = figures(w);
      return {
        body: {
          totals: {
            outstandingAmount: f.outstanding,
            outstandingCount: f.outstanding === '0.00' ? 0 : 10,
            overdueAmount: f.overdueAmount,
            overdueCount: f.overdueCount,
          },
          items: [],
          total: 0,
          page: 1,
          limit: 20,
          totalPages: 0,
        },
      };
    }
    return undefined;
  };
}
