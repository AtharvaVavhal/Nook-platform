import {
  BedDouble,
  CalendarClock,
  ClipboardList,
  DoorOpen,
  IndianRupee,
  TriangleAlert,
  UserPlus,
  Wrench,
} from 'lucide-react';
import type { CSSProperties } from 'react';
import type { Attention, Card, Target } from './dashboardSummary';

const CARD_ICONS = {
  occupancy: BedDouble,
  beds: DoorOpen,
  money: ClipboardList,
  outstanding: IndianRupee,
  departures: CalendarClock,
};
const ATTENTION_ICONS = {
  setup: ClipboardList,
  overdue: TriangleAlert,
  notices: CalendarClock,
  admissions: UserPlus,
  review: TriangleAlert,
  service: Wrench,
};

/** Text with rupee amounts in it: each amount stays whole, and shrinks only if its box cannot hold it. */
function WithAmounts({ text }: { text: string }) {
  return text.split(/(₹[\d,]+(?:\.\d+)?)/).map((part, n) =>
    n % 2 ? (
      <span key={n} className="dash-amount" style={{ '--chars': part.length } as CSSProperties}>
        {part}
      </span>
    ) : (
      part
    ),
  );
}

/** Moves to a panel without changing the address, which would drop the selected property. */
function jumpTo(panel: string) {
  const heading = document.getElementById(panel);
  heading?.focus({ preventScroll: true });
  heading?.scrollIntoView({ block: 'start' });
}

function CardBody({ card }: { card: Card }) {
  const Icon = CARD_ICONS[card.key];
  return (
    <>
      <span className="dash-kpi-label">
        <Icon size={16} aria-hidden="true" />
        {card.label}
      </span>
      <strong className={card.words ? 'dash-kpi-words' : undefined}>{card.value}</strong>
      {card.progress ? (
        <progress max={card.progress.all || 1} value={card.progress.done} aria-hidden="true" />
      ) : null}
      {card.detail ? (
        <span className="dash-kpi-detail">
          <WithAmounts text={card.detail} />
        </span>
      ) : null}
    </>
  );
}

function CardShell({ card, target }: { card: Card; target: Target | undefined }) {
  const className = `dash-kpi${card.tone ? ` dash-kpi-${card.tone}` : ''}`;
  if (!target)
    return (
      <div className={className}>
        <CardBody card={card} />
      </div>
    );
  if ('href' in target)
    return (
      <a className={className} href={target.href}>
        <CardBody card={card} />
      </a>
    );
  return (
    <button type="button" className={className} onClick={() => jumpTo(target.panel)}>
      <CardBody card={card} />
    </button>
  );
}

export function SummaryCards({ cards }: { cards: Card[] }) {
  return (
    <ul className="dash-kpis" aria-label="Summary">
      {cards.map((card) => (
        <li
          key={card.key}
          data-card={card.key}
          // A long amount widens its card so it stays on one line.
          style={{ '--chars': card.words ? 1 : card.value.length } as CSSProperties}
        >
          <CardShell card={card} target={card.target} />
        </li>
      ))}
    </ul>
  );
}

export function NeedsAttention({ items, unchecked }: { items: Attention[]; unchecked: string[] }) {
  return (
    <section className="fin-card dash-panel dash-attention" aria-labelledby="dash-attention">
      <h2 id="dash-attention">Needs attention</h2>
      {unchecked.length > 0 ? (
        <p className="fin-note dash-warning" role="note">
          Could not check {unchecked.join(' or ')}. Refresh to try again.
        </p>
      ) : null}
      {items.length > 0 ? (
        <ul>
          {items.map((item) => {
            const Icon = ATTENTION_ICONS[item.key];
            return (
              <li key={item.key} data-attention={item.key}>
                <span className="dash-attention-icon">
                  <Icon size={18} aria-hidden="true" />
                </span>
                <span className="dash-attention-text">
                  <strong>
                    <WithAmounts text={item.title} />
                  </strong>
                  <small>{item.detail}</small>
                </span>
                <a className="outline-button" href={item.href}>
                  {item.action}
                  <span aria-hidden="true"> →</span>
                </a>
              </li>
            );
          })}
        </ul>
      ) : unchecked.length === 0 ? (
        <p className="fin-hint dash-empty">Nothing needs your attention for this property.</p>
      ) : null}
    </section>
  );
}
