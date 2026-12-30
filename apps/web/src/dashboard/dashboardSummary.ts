/**
 * What the five summary cards and the "Needs attention" list say. Pure rules over the server's figures: nothing is
 * added or subtracted, and a figure that is missing reads "Unavailable", never zero. Setup counts reach owners only.
 */
import { formatDate, formatMoney, monthLabel } from '../finance/financeFormat';
import { financeLinks } from '../finance/financeRoute';
import { coverageText } from '../finance/MoneyStates';
import { moneyState, setupCoverageFor } from '../finance/moneyState';
import { opsLinks } from '../ops/opsRoute';
import type { Dashboard, NoticeDecisionReason } from './dashboardApi';
import { percentText, plural } from './dashboardRules';

/** A place to go: another screen, or a panel further down this page. */
export type Target = { href: string } | { panel: string };

export interface Card {
  key: 'occupancy' | 'beds' | 'money' | 'outstanding' | 'departures';
  label: string;
  value: string;
  /** True when the value is words ("Unavailable"), not a figure. */
  words?: boolean;
  detail?: string;
  tone?: 'warn' | 'danger' | 'muted';
  progress?: { done: number; all: number };
  target?: Target;
}

const AMOUNT = /^-?\d+(\.\d+)?$/;
const unavailable = (key: Card['key'], label: string): Card => ({
  key,
  label,
  value: 'Unavailable',
  words: true,
  detail: 'Could not be loaded',
  tone: 'muted',
});
const noAccess = (key: Card['key'], label: string): Card => ({
  key,
  label,
  value: 'No access',
  words: true,
  tone: 'muted',
});

const dayMonth = (date: string) => formatDate(date).replace(/\s\d{4}$/, '');

function money(dashboard: Dashboard, owner: boolean) {
  const { coverage, unknown } = setupCoverageFor(owner, dashboard.setupCoverage);
  const finance = dashboard.finance;
  const state = finance
    ? moneyState({
        invoiceCount: finance.invoiceCount,
        outstanding: finance.outstanding,
        overdue: finance.overdue?.amount,
        coverage,
      })
    : null;
  return { finance, state, coverage, unknown };
}

export function summaryCards(dashboard: Dashboard, owner: boolean): Card[] {
  const { inventory, bookings, departures } = dashboard;
  const { finance, state, coverage, unknown } = money(dashboard, owner);
  const days = dashboard.days;

  const occupancy: Card = {
    key: 'occupancy',
    label: 'Occupancy',
    value: percentText(Math.round(inventory.occupancyPercent)),
    detail: `${inventory.occupiedBeds} of ${plural(inventory.beds, 'bed')}`,
    target: { panel: 'dash-occupancy' },
  };

  let beds: Card;
  if (inventory.bookableBeds === null) beds = noAccess('beds', 'Bookable beds');
  else if (typeof inventory.bookableBeds !== 'number') beds = unavailable('beds', 'Bookable beds');
  else
    beds = {
      key: 'beds',
      label: 'Bookable beds',
      value: String(inventory.bookableBeds),
      // Each figure is the server's own. They describe different things and do not add up.
      detail: [
        `${inventory.availableBeds} vacant now`,
        ...(bookings ? [`${bookings.committedBeds} reserved`] : []),
        `${inventory.outOfServiceBeds} out of service`,
      ].join(' · '),
      target: { panel: 'dash-occupancy' },
      ...(inventory.anomalies.stayNeedsReview > 0
        ? { detail: 'Booking blocked: a stay needs review', tone: 'danger' as const }
        : {}),
    };

  const month = monthLabel(dashboard.month);
  const collectedLabel = `Collected · ${month}`;
  let third: Card;
  if (owner && unknown) third = unavailable('money', 'Financial setup');
  else if (coverage && coverage.pending > 0)
    third = {
      key: 'money',
      label: 'Financial setup',
      value: `${coverage.completed} / ${coverage.eligible}`,
      detail: 'residents set up',
      progress: { done: coverage.completed, all: coverage.eligible },
      tone: 'warn',
      target: { href: financeLinks.setupPending(dashboard.property.id) },
    };
  else if (!finance) third = noAccess('money', collectedLabel);
  else if (coverage && coverage.eligible === 0 && finance.invoiceCount === 0)
    third = {
      key: 'money',
      label: 'Financial setup',
      value: 'No residents',
      words: true,
      detail: 'Nothing to set up',
    };
  else if (state === 'unavailable' || !AMOUNT.test(finance.collected ?? ''))
    third = unavailable('money', collectedLabel);
  else if (finance.invoiceCount === 0)
    third = {
      key: 'money',
      label: collectedLabel,
      value: 'No invoices yet',
      words: true,
      tone: 'muted',
      target: { panel: 'dash-finance' },
    };
  else
    third = {
      key: 'money',
      label: collectedLabel,
      value: formatMoney(finance.collected),
      detail: 'Payments received this month',
      target: { panel: 'dash-finance' },
    };

  const partial = unknown
    ? ' · setup coverage not checked'
    : coverage && coverage.pending > 0
      ? ` · partial (${coverage.completed}/${coverage.eligible} set up)`
      : '';
  let owed: Card;
  if (!finance) owed = noAccess('outstanding', 'Outstanding');
  else if (state === 'unavailable' || state === null)
    owed = unavailable('outstanding', 'Outstanding');
  else if (state === 'setup-pending' || state === 'no-invoices')
    owed = {
      key: 'outstanding',
      label: 'Outstanding',
      value: state === 'setup-pending' ? 'Setup pending' : 'No invoices yet',
      words: true,
      detail: 'Nothing has been billed',
      tone: 'muted',
      target: { panel: 'dash-finance' },
    };
  else
    owed = {
      key: 'outstanding',
      label: 'Outstanding',
      value: formatMoney(finance.outstanding),
      detail:
        (state === 'overdue'
          ? `${formatMoney(finance.overdue.amount)} overdue`
          : state === 'paid'
            ? 'All issued invoices paid'
            : 'Nothing overdue') + partial,
      ...(state === 'overdue' ? { tone: 'danger' as const } : {}),
      target: { href: financeLinks.propertyOutstanding(dashboard.property.id) },
    };

  let leaving: Card;
  if (departures === null) leaving = noAccess('departures', 'Upcoming departures');
  else if (typeof departures?.count !== 'number')
    leaving = unavailable('departures', 'Upcoming departures');
  else {
    const next = departures.items[0];
    leaving = {
      key: 'departures',
      label: 'Upcoming departures',
      value: String(departures.count),
      detail: next ? `Next on ${dayMonth(next.departureDate)}` : `None in the next ${days} days`,
      target: { panel: 'dash-departures' },
    };
  }

  return [occupancy, beds, third, owed, leaving];
}

export interface Attention {
  key: 'setup' | 'overdue' | 'notices' | 'admissions' | 'review' | 'service';
  title: string;
  detail: string;
  action: string;
  href: string;
}

const REASONS: Record<NoticeDecisionReason, string> = {
  SHORT_NOTICE: 'short notice',
  PENDING_REVIEW: 'awaiting review',
  CHANGE_REQUESTED: 'change requested',
  WITHDRAWAL_REQUESTED: 'withdrawal requested',
};
const NAMED = 3;

/** `unchecked` names what could not be looked at, so an empty list never reads as "all clear" by mistake. */
export function needsAttention(
  dashboard: Dashboard,
  owner: boolean,
): { items: Attention[]; unchecked: string[] } {
  const items: Attention[] = [];
  const unchecked: string[] = [];
  const { property, inventory, tenants, noticesToDecide } = dashboard;
  const { finance, state, coverage, unknown } = money(dashboard, owner);

  if (unknown) unchecked.push('financial setup');
  if (coverage && coverage.pending > 0) {
    const text = coverageText(coverage);
    items.push({
      key: 'setup',
      title: text.done,
      detail: text.pending,
      action: text.action,
      href: financeLinks.setupPending(property.id),
    });
  }
  if (finance && state === 'unavailable') unchecked.push('overdue invoices');
  if (finance && state === 'overdue')
    items.push({
      key: 'overdue',
      title: `${plural(finance.overdue.count, 'overdue invoice')} · ${formatMoney(finance.overdue.amount)}`,
      detail: `${property.name}, all months.`,
      action: 'Review',
      href: financeLinks.propertyOutstanding(property.id),
    });
  if (noticesToDecide === undefined) unchecked.push('vacating notices');
  if (noticesToDecide && noticesToDecide.count > 0) {
    const named = noticesToDecide.items.slice(0, NAMED).map((notice) => {
      const why = notice.reasons.map((reason) => REASONS[reason]).join(', ');
      return `${notice.residentName}: ${why}, leaving ${formatDate(notice.departureDate)}`;
    });
    const more = noticesToDecide.count - named.length;
    items.push({
      key: 'notices',
      title: `${plural(noticesToDecide.count, 'vacating notice')} to decide`,
      detail: named.join('; ') + (more > 0 ? `; and ${more} more` : ''),
      action: 'All notices',
      href: opsLinks.vacatingNotices,
    });
  }
  const arrivals = tenants?.upcomingCheckIns;
  if (arrivals) {
    const without = arrivals.items.filter((item) => item.admissionStatus === 'NONE');
    if (without.length > 0) {
      // The list is capped, so beyond it only a lower bound is known.
      const capped = arrivals.count > arrivals.items.length;
      items.push({
        key: 'admissions',
        title: `${capped ? 'At least ' : ''}${plural(without.length, 'arrival')} without an admission`,
        detail: `First arrives ${formatDate(without[0]!.startDate)}.`,
        action: 'All admissions',
        href: opsLinks.admissions,
      });
    }
  }
  const { stayNeedsReview } = inventory.anomalies;
  if (stayNeedsReview > 0)
    items.push({
      key: 'review',
      title: `${plural(stayNeedsReview, 'stay needs', 'stays need')} a bed history review`,
      detail: `Until corrected, the free-bed list for new bookings cannot load in any property.${owner ? ' Still counted in financial setup.' : ''}`,
      action: 'All check-ins',
      href: opsLinks.checkIns,
    });
  if (inventory.outOfServiceBeds > 0)
    items.push({
      key: 'service',
      title: `${plural(inventory.outOfServiceBeds, 'bed')} out of service`,
      detail: 'Not counted as vacant or bookable.',
      action: 'View property',
      href: opsLinks.property(property.id),
    });
  return { items, unchecked };
}
