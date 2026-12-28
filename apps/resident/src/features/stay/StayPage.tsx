import { api } from '../../api/index.js';
import type { CurrentStay, Stay, UpcomingStay } from '../../api/types.js';
import { formatDate, formatDateTime, formatInr, upcomingRentRows } from '../../lib/format.js';
import { hrefs } from '../../lib/route.js';
import { stayStatus, upcomingStageLabel } from '../../lib/status.js';
import type { Tone } from '../../lib/status.js';
import {
  CHECK_IN_STEPS,
  agreementSummary,
  checkInProgress,
  endLabel,
  noticeSummary,
} from '../../lib/stayView.js';
import { useResource } from '../../lib/useResource.js';
import { StatusBadge } from '../../ui/Badge.js';
import { Banner, EmptyState, ErrorState, SkeletonCard } from '../../ui/Feedback.js';
import { Icon, type IconName } from '../../ui/Icon.js';
import { Card, DefList, PageHeader } from '../../ui/Layout.js';
import { statuses as noticeStatusLabel } from '../vacating-notice/VacatingNoticePage.js';

export function StayPage() {
  const { state, reload } = useResource((s) => api.stay(s), []);
  return (
    <div className="rp-stack rp-stack--lg">
      <PageHeader title="Stay" subtitle="Where you live and how long you are booked." />
      {state.status === 'loading' ? (
        <Card>
          <SkeletonCard lines={5} label="Loading your stay" />
        </Card>
      ) : null}
      {state.status === 'error' ? (
        <Card>
          <ErrorState error={state.error} onRetry={reload} />
        </Card>
      ) : null}
      {state.status === 'ready' ? <StayDetails stay={state.data} /> : null}
      {/* Account level: loads on its own, so a failure here never hides the stay above and the reverse. */}
      <AccountSection />
    </div>
  );
}

function StayDetails({ stay }: { stay: Stay }) {
  const hasAnything = Boolean(stay.current) || stay.upcoming.length > 0 || Boolean(stay.lastStay);
  return (
    <>
      {stay.status === 'UNDER_REVIEW' ? (
        <Banner tone="warning" role="status">
          <strong>Your stay is under review.</strong> Your hostel is checking your records. Details
          will appear here once that is done. If this lasts long, ask your hostel.
        </Banner>
      ) : null}

      {stay.current ? (
        <section className="rp-stack" aria-labelledby="current-title">
          <h2 id="current-title" className="rp-group-title">
            Current stay
          </h2>
          <CurrentStayCard stay={stay.current} />
        </section>
      ) : null}

      {stay.upcoming.length > 0 ? (
        <section className="rp-stack" aria-labelledby="upcoming-title">
          <h2 id="upcoming-title" className="rp-group-title">
            Upcoming {stay.upcoming.length === 1 ? 'stay' : 'stays'}
          </h2>
          {stay.upcoming.map((u, i) => (
            <UpcomingStayCard key={`${u.startDate}-${i}`} stay={u} index={i} />
          ))}
        </section>
      ) : null}

      {stay.lastStay ? (
        <section className="rp-stack" aria-labelledby="previous-title">
          <h2 id="previous-title" className="rp-group-title">
            Previous stay
          </h2>
          <Card>
            <DefList
              rows={[{ label: 'Checked out', value: formatDateTime(stay.lastStay.checkedOutAt) }]}
            />
          </Card>
        </section>
      ) : null}

      {!hasAnything && stay.status !== 'UNDER_REVIEW' ? (
        <Card>
          <EmptyState
            icon="bed"
            title="No stay on record yet"
            text="When your hostel assigns you a room, your stay details will appear here."
          />
        </Card>
      ) : null}
    </>
  );
}

/** The hostel name leads every stay card, current or upcoming, in the same place and style. */
function StayCardHead({
  id,
  hostel,
  badge,
}: {
  id: string;
  hostel: string;
  badge: React.ReactNode;
}) {
  return (
    <div className="rp-card__head rp-stay__head">
      <h3 id={id} className="rp-card__title rp-stay__host">
        {hostel}
      </h3>
      {badge}
    </div>
  );
}

function RoomBed({ room, bed }: { room: string; bed: string }) {
  return (
    <dl className="rp-fields">
      <div className="rp-fields__item">
        <dt>Room</dt>
        <dd>{room}</dd>
      </div>
      <div className="rp-fields__item">
        <dt>Bed</dt>
        <dd>{bed}</dd>
      </div>
    </dl>
  );
}

function CurrentStayCard({ stay }: { stay: CurrentStay }) {
  return (
    <section className="rp-card" aria-labelledby="current-host">
      <StayCardHead
        id="current-host"
        hostel={stay.hostelName}
        badge={<StatusBadge status={stayStatus('CURRENT')} />}
      />
      <div className="rp-stack">
        <RoomBed room={stay.roomNumber} bed={stay.bedNumber} />
        <DefList
          rows={[
            { label: 'Stay started', value: formatDate(stay.checkInDate) },
            { label: 'Expected end', value: endLabel(stay.expectedCheckOutDate) },
            { label: 'Monthly rent', value: formatInr(stay.monthlyRent) },
            ...upcomingRentRows(stay.upcomingRent),
            { label: 'Status', value: stay.stayStatus === 'ACTIVE' ? 'Active' : stay.stayStatus },
          ]}
        />
      </div>
    </section>
  );
}

function UpcomingStayCard({ stay, index }: { stay: UpcomingStay; index: number }) {
  const id = `upcoming-host-${index}`;
  return (
    <section className="rp-card" aria-labelledby={id}>
      <StayCardHead
        id={id}
        hostel={stay.hostelName}
        badge={<StatusBadge status={stayStatus('UPCOMING')} />}
      />
      <div className="rp-stack">
        <RoomBed room={stay.roomNumber} bed={stay.bedNumber} />
        <DefList
          rows={[
            { label: 'Starts', value: formatDate(stay.startDate) },
            { label: 'Ends', value: endLabel(stay.endDate) },
            { label: 'Monthly rent', value: formatInr(stay.monthlyRent) },
          ]}
        />
        <CheckInProgress stage={stay.stage} />
      </div>
    </section>
  );
}

/** Check-in progress from the server's stage. The steps carry no dates because the server sends none. */
function CheckInProgress({ stage }: { stage: string }) {
  const progress = checkInProgress(stage);
  if (progress.kind === 'note')
    return (
      <Banner tone="info" role="status">
        <strong>{upcomingStageLabel(progress.stage)}.</strong>{' '}
        {progress.stage === 'START_DATE_PASSED'
          ? 'Your hostel completes your check-in; nothing is needed from you here.'
          : 'Ask your hostel if you are unsure what happens next.'}
      </Banner>
    );
  return (
    <div className="rp-progress">
      <p className="rp-progress__text">
        <strong>Progress:</strong> {progress.current}{' '}
        <span className="rp-progress__sub">
          · step {progress.index + 1} of {progress.total}
        </span>
      </p>
      <ol className="rp-steps" aria-label="Check-in progress">
        {CHECK_IN_STEPS.map((step, i) => {
          const done = i < progress.index;
          const now = i === progress.index;
          return (
            <li
              key={step.stage}
              className={done ? 'is-done' : now ? 'is-now' : undefined}
              {...(now ? { 'aria-current': 'step' as const } : {})}
            >
              <span className="rp-steps__dot" aria-hidden="true">
                {done ? <Icon name="check" /> : null}
              </span>
              <span>
                {step.label}
                {done ? <span className="rp-visually-hidden"> (done)</span> : null}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** Agreement and vacating notices belong to the account, not to one stay, so they live in their own section. */
function AccountSection() {
  const agreements = useResource((s) => api.agreements(s), []);
  const notices = useResource((s) => api.vacatingNotices(s), []);
  return (
    <section className="rp-stack rp-account" aria-labelledby="account-title">
      <div>
        <h2 id="account-title" className="rp-group-title">
          Agreement and notices
        </h2>
        <p className="rp-account__note">
          These belong to your account as a whole, not to one stay above.
        </p>
      </div>
      <LinkCard
        href={hrefs.agreement}
        icon="file"
        title="Agreement"
        loading={agreements.state.status === 'loading'}
        error={agreements.state.status === 'error'}
        onRetry={agreements.reload}
        {...(agreements.state.status === 'ready'
          ? (() => {
              const s = agreementSummary(agreements.state.data);
              return { badge: s.badge, lines: [s.detail] };
            })()
          : {})}
      />
      <LinkCard
        href={hrefs.vacatingNotice}
        icon="clock"
        title="Vacating notice"
        loading={notices.state.status === 'loading'}
        error={notices.state.status === 'error'}
        onRetry={notices.reload}
        {...(notices.state.status === 'ready'
          ? (() => {
              const s = noticeSummary(
                notices.state.data.items,
                (st) => noticeStatusLabel[st] ?? 'View',
              );
              return {
                badge: s.badge,
                lines:
                  s.lines.length > 0
                    ? s.lines
                    : [
                        s.badge.label === 'None submitted'
                          ? 'Tell your hostel when you plan to leave.'
                          : 'Your earlier notices are closed.',
                      ],
                more: s.more,
              };
            })()
          : {})}
      />
    </section>
  );
}

function LinkCard({
  href,
  icon,
  title,
  badge,
  lines,
  more,
  loading,
  error,
  onRetry,
}: {
  href: string;
  icon: IconName;
  title: string;
  badge?: { label: string; tone: Tone };
  lines?: string[];
  more?: number;
  loading: boolean;
  error: boolean;
  onRetry: () => void;
}) {
  if (loading)
    return (
      <Card>
        <SkeletonCard lines={2} label={`Loading ${title.toLowerCase()}`} />
      </Card>
    );
  if (error)
    return (
      <Card>
        <p className="rp-linkcard__error">
          <strong>{title}:</strong> not available right now.{' '}
          <button type="button" className="rp-linkbtn" onClick={onRetry}>
            Try again
          </button>{' '}
          or <a href={href}>open it</a>.
        </p>
      </Card>
    );
  return (
    <a className="rp-linkcard" href={href}>
      <span className="rp-linkcard__icon">
        <Icon name={icon} />
      </span>
      <span className="rp-linkcard__body">
        <strong className="rp-linkcard__title">{title}</strong>
        {(lines ?? []).map((l) => (
          <span key={l} className="rp-linkcard__line">
            {l}
          </span>
        ))}
        {more ? <span className="rp-linkcard__line">+{more} more</span> : null}
        {badge ? (
          <span>
            <StatusBadge status={badge} />
          </span>
        ) : null}
      </span>
      <Icon name="chevron" className="rp-row__chev" />
    </a>
  );
}
