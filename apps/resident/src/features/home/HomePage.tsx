import { api } from '../../api/index.js';
import type {
  AgreementSummary,
  Invoice,
  Payment,
  PhotoStatus,
  RentSummary,
  ResidentDepositList,
  Stay,
  VacatingNoticeList,
} from '../../api/types.js';
import { useProfile } from '../../auth/AuthContext.js';
import {
  formatBillingPeriod,
  formatDate,
  formatInr,
  greeting,
  isZeroAmount,
  methodLabel,
  upcomingRentRows,
} from '../../lib/format.js';
import {
  assessHome,
  REASON_TEXT,
  type HomeAction,
  type HomeAssessment,
  type ReasonCode,
} from '../../lib/homeStatus.js';
import { mergeActivity, type Activity } from '../../lib/activity.js';
import { hrefs } from '../../lib/route.js';
import { invoiceStatus, paymentStatus, rentStatus, stayStatus } from '../../lib/status.js';
import { useResource, type Resource } from '../../lib/useResource.js';
import { useRentSummary } from '../../shell/RentSummaryContext.js';
import { StatusBadge } from '../../ui/Badge.js';
import { Banner, EmptyState, ErrorState, SkeletonCard, SkeletonRows } from '../../ui/Feedback.js';
import { Icon, type IconName } from '../../ui/Icon.js';
import { Card, DefList, PageHeader } from '../../ui/Layout.js';
import { statuses as noticeStatusLabel } from '../vacating-notice/VacatingNoticePage.js';

/** How many mixed payments and invoices the dashboard lists. */
const ACTIVITY_COUNT = 4;

export function HomePage() {
  const profile = useProfile();
  const rent = useRentSummary();
  const stay = useResource((s) => api.stay(s), []);
  const deposits = useResource((s) => api.deposits(s), []);
  const agreements = useResource((s) => api.agreements(s), []);
  const photo = useResource((s) => api.photoStatus(s), []);
  const notices = useResource((s) => api.vacatingNotices(s), []);
  const invoices = useResource((s) => api.invoices(1, ACTIVITY_COUNT, s), []);
  const payments = useResource((s) => api.payments(1, ACTIVITY_COUNT, s), []);

  const assessment = assessHome({
    rent: rent.state,
    deposits: deposits.state,
    agreements: agreements.state,
    photo: photo.state,
  });
  const current = stay.state.status === 'ready' ? stay.state.data.current : null;
  const subtitle = [
    current?.hostelName ?? profile.organizationName,
    current ? `Room ${current.roomNumber}` : '',
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <div className="rp-stack rp-stack--lg rp-home">
      <PageHeader
        title={`${greeting(new Date().getHours())}, ${profile.firstName}`}
        subtitle={subtitle}
      />
      <Attention actions={assessment.actions} />
      <StatusLine assessment={assessment} />
      <RentHero resource={rent.state} onRetry={rent.reload} assessment={assessment} />
      <HistoricalNote resource={rent.state} />
      <GuardianNote resource={photo.state} />
      <Shortcuts agreements={agreements.state} deposits={deposits.state} notices={notices.state} />
      <div className="rp-grid rp-grid--2">
        <StayCard resource={stay.state} onRetry={stay.reload} />
        <RecentActivity
          invoices={invoices.state}
          payments={payments.state}
          onRetry={() => {
            invoices.reload();
            payments.reload();
          }}
        />
      </div>
    </div>
  );
}

/* ---------- needs your attention ---------- */

function actionView(action: HomeAction): {
  href: string;
  icon: IconName;
  title: string;
  hint: string;
} {
  if (action.kind === 'agreement')
    return {
      href: action.agreementId ? hrefs.agreementDetail(action.agreementId) : hrefs.agreement,
      icon: 'file',
      title: 'Read and accept your stay agreement',
      hint: 'Your hostel has sent it to you',
    };
  if (action.kind === 'photo')
    return {
      href: hrefs.profile,
      icon: 'camera',
      title: 'Your hostel needs a photo of you',
      hint: 'Add it from your profile',
    };
  return {
    href: hrefs.deposits,
    icon: 'shield',
    title: action.amount
      ? `Security deposit still to be collected: ${formatInr(action.amount)}`
      : 'Security deposit still to be collected',
    hint: 'See your deposit',
  };
}

function Attention({ actions }: { actions: HomeAction[] }) {
  if (actions.length === 0) return null;
  return (
    <section className="rp-attn" aria-labelledby="home-attention">
      <div className="rp-attn__head">
        <h2 id="home-attention" className="rp-card__title">
          Needs your attention
        </h2>
        <span className="rp-attn__count">
          {actions.length}
          <span className="rp-visually-hidden"> {actions.length === 1 ? 'item' : 'items'}</span>
        </span>
      </div>
      <ul className="rp-attn__list">
        {actions.map((action) => {
          const v = actionView(action);
          return (
            <li key={action.kind}>
              <a className="rp-attn__item" href={v.href}>
                <span className="rp-attn__icon">
                  <Icon name={v.icon} />
                </span>
                <span className="rp-attn__text">
                  <strong>{v.title}</strong>
                  <span>{v.hint}</span>
                </span>
                <Icon name="chevron" className="rp-row__chev" />
              </a>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/* ---------- financial reassurance ---------- */

/** The reasons the balance card already explains in its own words; repeating them would only add noise. */
const SAID_BY_BALANCE_CARD: ReadonlySet<ReasonCode> = new Set([
  'RENT_FAILED',
  'SETUP_PENDING',
  'RENT_UNKNOWN',
  'NO_INVOICES',
  'PHOTO_WAITING', // shown on its own, as before
]);

function StatusLine({ assessment }: { assessment: HomeAssessment }) {
  // The region always exists, so a change of status is announced politely rather than appearing silently.
  let body = null;
  if (!assessment.loading && assessment.actions.length === 0 && !assessment.owing) {
    if (assessment.clear)
      body = (
        <div className="rp-status rp-status--ok">
          <Icon name="check" />
          <strong>You’re all caught up</strong>
        </div>
      );
    else {
      const reasons = assessment.reasons.filter((r) => !SAID_BY_BALANCE_CARD.has(r));
      if (reasons.length > 0)
        body = (
          <div className="rp-status rp-status--unsure">
            <Icon name="info" />
            <span>
              <strong>Some things can’t be confirmed yet</strong>
              {reasons.slice(0, 2).map((r) => (
                <span key={r} className="rp-status__reason">
                  {REASON_TEXT[r]}
                </span>
              ))}
            </span>
          </div>
        );
    }
  }
  return (
    <div role="status" aria-live="polite">
      {body}
    </div>
  );
}

function RentHero({
  resource,
  onRetry,
  assessment,
}: {
  resource: Resource<RentSummary>;
  onRetry: () => void;
  assessment: HomeAssessment;
}) {
  if (resource.status === 'loading')
    return (
      <div className="rp-hero rp-hero--compact" aria-busy="true">
        <SkeletonCard lines={2} label="Loading your balance" />
      </div>
    );
  if (resource.status === 'error')
    return (
      <Card>
        <ErrorState error={resource.error} onRetry={onRetry} />
      </Card>
    );
  const rent = resource.data;
  if (rent.financialSetupPending)
    return (
      <section className="rp-hero rp-hero--calm rp-hero--compact" aria-label="Rent">
        <h2>Financial setup pending</h2>
        <p>
          Your hostel is verifying rent, security deposit and historical dues. Billing has not been
          authorized.
        </p>
      </section>
    );
  if (rent.status === 'NO_INVOICES')
    return (
      <section className="rp-hero rp-hero--calm rp-hero--compact" aria-label="Rent">
        <div className="rp-hero__top">
          <span className="rp-eyebrow">Rent</span>
          <StatusBadge status={rentStatus(rent.status)} />
        </div>
        <p className="rp-hero__amount">No invoices yet</p>
        <p className="rp-hero__meta">
          Your invoices will appear here once your hostel issues them.
        </p>
      </section>
    );
  // Overdue is part of the outstanding balance, so when the server sends the same figure for both it is shown once.
  // The two strings are only compared for equality; nothing is added or subtracted.
  const showOverdue = !isZeroAmount(rent.overdue) && rent.overdue !== rent.outstanding;
  // "All paid up" is a statement about invoices, so it is only said when the figures are known zero and nothing else is unresolved.
  const paidUp =
    rent.status === 'PAID_UP' &&
    isZeroAmount(rent.outstanding) &&
    isZeroAmount(rent.overdue) &&
    !assessment.historical;
  return (
    <section className="rp-hero rp-hero--compact" aria-label="Rent balance">
      <div className="rp-hero__top">
        <span className="rp-eyebrow">Outstanding balance</span>
        <StatusBadge status={rentStatus(rent.status)} />
      </div>
      <p className="rp-hero__amount rp-num">{formatInr(rent.outstanding)}</p>
      <div className="rp-hero__meta">
        {paidUp ? <span>You're all paid up. Thank you.</span> : null}
        {rent.nextDueDate && !paidUp ? (
          <span>
            Next due <strong>{formatDate(rent.nextDueDate)}</strong>
          </span>
        ) : null}
        {showOverdue ? (
          <span>
            Overdue <strong className="rp-num">{formatInr(rent.overdue)}</strong>
          </span>
        ) : null}
        <span>
          Paid so far <strong className="rp-num">{formatInr(rent.totalPaid)}</strong>
        </span>
      </div>
      <a className="rp-hero__link" href={hrefs.rent}>
        Invoices and payments <Icon name="chevron" className="rp-row__chev" />
      </a>
    </section>
  );
}

/** Historical rent is its own line with its own words. It is never added to, or shown inside, the invoice balance. */
function HistoricalNote({ resource }: { resource: Resource<RentSummary> }) {
  if (resource.status !== 'ready') return null;
  const rent = resource.data;
  if (rent.historicalOutstanding === undefined || isZeroAmount(rent.historicalOutstanding))
    return null;
  return (
    <Banner tone="info">
      Historical rent recorded by your hostel
      {rent.historicalOutstandingAsOf ? ` as of ${formatDate(rent.historicalOutstandingAsOf)}` : ''}
      : <strong className="rp-num">{formatInr(rent.historicalOutstanding)}</strong>. This amount is
      tracked separately from Nook invoices and is not included in the balance above; contact
      management for the current balance.
    </Banner>
  );
}

/** The photograph cannot be added until the hostel records guardian consent: said as information, never as a task. */
function GuardianNote({ resource }: { resource: Resource<PhotoStatus> }) {
  if (resource.status !== 'ready') return null;
  if (resource.data.policy !== 'REQUIRED' || resource.data.status !== 'AWAITING_GUARDIAN_CONSENT')
    return null;
  return (
    <Banner tone="info" role="status">
      {REASON_TEXT.PHOTO_WAITING}
    </Banner>
  );
}

/* ---------- shortcuts ---------- */

function agreementHint(r: Resource<AgreementSummary[]>): string {
  if (r.status === 'loading') return 'Loading';
  if (r.status === 'error') return 'Not available';
  if (r.data.some((a) => a.status === 'ISSUED')) return 'Waiting for you';
  if (r.data.some((a) => a.status === 'ACCEPTED' && a.current)) return 'Accepted';
  return r.data.length === 0 ? 'None yet' : 'View';
}

function depositHint(r: Resource<ResidentDepositList>): string {
  if (r.status === 'loading') return 'Loading';
  if (r.status === 'error') return 'Not available';
  if (r.data.financialSetupPending) return 'Being verified';
  const [only, ...more] = r.data.items;
  if (!only) return 'Not recorded';
  return more.length === 0
    ? `${formatInr(only.heldBalance)} held`
    : `${r.data.items.length} deposits`;
}

function noticeHint(r: Resource<VacatingNoticeList>): string {
  if (r.status === 'loading') return 'Loading';
  if (r.status === 'error') return 'Not available';
  const open = r.data.items.find((n) => n.status !== 'WITHDRAWN' && n.status !== 'COMPLETED');
  if (open) return noticeStatusLabel[open.status] ?? 'View';
  return r.data.items.length === 0 ? 'None submitted' : 'View';
}

function Shortcuts({
  agreements,
  deposits,
  notices,
}: {
  agreements: Resource<AgreementSummary[]>;
  deposits: Resource<ResidentDepositList>;
  notices: Resource<VacatingNoticeList>;
}) {
  const tiles: Array<{ href: string; icon: IconName; title: string; hint: string }> = [
    { href: hrefs.agreement, icon: 'file', title: 'Agreement', hint: agreementHint(agreements) },
    { href: hrefs.deposits, icon: 'shield', title: 'Deposit', hint: depositHint(deposits) },
    {
      href: hrefs.vacatingNotice,
      icon: 'clock',
      title: 'Vacating notice',
      hint: noticeHint(notices),
    },
  ];
  return (
    <nav className="rp-tiles" aria-label="Shortcuts">
      {tiles.map((t) => (
        <a key={t.title} className="rp-tile" href={t.href}>
          <Icon name={t.icon} />
          <strong>{t.title}</strong>
          <span>{t.hint}</span>
        </a>
      ))}
    </nav>
  );
}

/* ---------- stay snapshot ---------- */

function StayCard({ resource, onRetry }: { resource: Resource<Stay>; onRetry: () => void }) {
  return (
    <Card
      title="Your stay"
      action={
        resource.status === 'ready' ? (
          <StatusBadge status={stayStatus(resource.data.status)} />
        ) : undefined
      }
    >
      {resource.status === 'loading' ? <SkeletonCard lines={3} label="Loading your stay" /> : null}
      {resource.status === 'error' ? <ErrorState error={resource.error} onRetry={onRetry} /> : null}
      {resource.status === 'ready' ? <StaySummary stay={resource.data} /> : null}
    </Card>
  );
}

function StaySummary({ stay }: { stay: Stay }) {
  if (stay.current)
    return (
      <div className="rp-stack">
        <DefList
          rows={[
            { label: 'Room', value: stay.current.roomNumber },
            { label: 'Bed', value: stay.current.bedNumber },
            { label: 'Monthly rent', value: formatInr(stay.current.monthlyRent) },
            ...upcomingRentRows(stay.current.upcomingRent),
          ]}
        />
        <a className="rp-link" href={hrefs.stay}>
          View stay details <Icon name="chevron" className="rp-row__chev" />
        </a>
      </div>
    );
  if (stay.status === 'UNDER_REVIEW')
    return (
      <Banner tone="warning" role="status">
        Your hostel is reviewing your stay records. Details will show here once that is done.
      </Banner>
    );
  const next = stay.upcoming[0];
  if (stay.status === 'UPCOMING' && next)
    return (
      <div className="rp-stack">
        <DefList
          rows={[
            { label: 'Hostel', value: next.hostelName },
            { label: 'Room', value: next.roomNumber },
            { label: 'Bed', value: next.bedNumber },
            { label: 'Starts', value: formatDate(next.startDate) },
          ]}
        />
        <a className="rp-link" href={hrefs.stay}>
          View stay details <Icon name="chevron" className="rp-row__chev" />
        </a>
      </div>
    );
  if (stay.status === 'COMPLETED' && stay.lastStay)
    return (
      <EmptyState
        icon="clock"
        title="Your last stay has ended"
        text={`It ended on ${formatDate(stay.lastStay.checkedOutAt)}.`}
      />
    );
  return (
    <EmptyState
      icon="bed"
      title="No stay on record yet"
      text="When your hostel assigns you a room, it will appear here."
    />
  );
}

/* ---------- recent activity: payments and invoices, newest first ---------- */

function RecentActivity({
  invoices,
  payments,
  onRetry,
}: {
  invoices: Resource<{ items: Invoice[] }>;
  payments: Resource<{ items: Payment[] }>;
  onRetry: () => void;
}) {
  const loading = invoices.status === 'loading' || payments.status === 'loading';
  const failed = invoices.status === 'error' || payments.status === 'error';
  const items = mergeActivity(
    payments.status === 'ready' ? payments.data.items : [],
    invoices.status === 'ready' ? invoices.data.items : [],
    ACTIVITY_COUNT,
  );
  return (
    <Card
      flush
      title="Recent activity"
      action={
        <a className="rp-link" href={hrefs.payments}>
          All payments
          <span className="rp-visually-hidden"> and receipts</span>
        </a>
      }
    >
      {loading ? <SkeletonRows rows={3} label="Loading recent activity" /> : null}
      {!loading && failed ? (
        <div className="rp-activity__error">
          <Banner tone="error" role="status">
            Some recent activity could not be loaded.{' '}
            <button type="button" className="rp-link rp-linkbtn" onClick={onRetry}>
              Try again
            </button>
          </Banner>
        </div>
      ) : null}
      {!loading && items.length > 0 ? (
        <ul className="rp-list">
          {items.map((a) => (
            <li key={`${a.kind}-${a.item.id}`}>
              <ActivityRow activity={a} />
            </li>
          ))}
        </ul>
      ) : null}
      {!loading && !failed && items.length === 0 ? (
        <EmptyState
          icon="inbox"
          title="Nothing yet"
          text="Invoices and payments from your hostel will appear here."
        />
      ) : null}
    </Card>
  );
}

function ActivityRow({ activity }: { activity: Activity }) {
  if (activity.kind === 'payment') {
    const p = activity.item;
    return (
      <a className="rp-row" href={hrefs.receipt(p.id)}>
        <div className="rp-row__main">
          <div className="rp-row__title">Payment · {methodLabel(p.method)}</div>
          <div className="rp-row__meta rp-num">
            {formatDate(p.paidAt)} · Receipt {p.receiptNumber}
          </div>
        </div>
        <div className="rp-row__side">
          <span className="rp-row__amount rp-num">{formatInr(p.amount)}</span>
          <StatusBadge status={paymentStatus(p.status)} />
        </div>
        <Icon name="chevron" className="rp-row__chev" />
      </a>
    );
  }
  const i = activity.item;
  const owing = !isZeroAmount(i.outstandingAmount);
  return (
    <a className="rp-row" href={hrefs.invoice(i.id)}>
      <div className="rp-row__main">
        <div className="rp-row__title">
          Invoice · {formatBillingPeriod(i.periodStart, i.periodEnd)}
        </div>
        <div className="rp-row__meta rp-num">Due {formatDate(i.dueDate)}</div>
      </div>
      <div className="rp-row__side">
        <span className="rp-row__amount rp-num">
          {formatInr(owing ? i.outstandingAmount : i.totalAmount)}
        </span>
        <StatusBadge status={invoiceStatus(i.status)} />
      </div>
      <Icon name="chevron" className="rp-row__chev" />
    </a>
  );
}
