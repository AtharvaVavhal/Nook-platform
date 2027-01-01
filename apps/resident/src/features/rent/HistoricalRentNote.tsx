import type { RentSummary } from '../../api/types.js';
import { formatDate, formatInr } from '../../lib/format.js';
import { hasHistoricalRent } from '../../lib/historicalRent.js';
import { Banner } from '../../ui/Feedback.js';

/** Historical rent is its own line with its own words, shown as recorded. It is never added to an invoice figure. */
export function HistoricalRentNote({ rent }: { rent: RentSummary }) {
  if (!hasHistoricalRent(rent)) return null;
  return (
    <Banner tone="info">
      Historical rent recorded by your hostel
      {rent.historicalOutstandingAsOf ? ` as of ${formatDate(rent.historicalOutstandingAsOf)}` : ''}
      : <strong className="rp-num">{formatInr(rent.historicalOutstanding)}</strong>. This is tracked
      separately from Nook invoices and is not included in any invoice balance. It may not be what
      you owe now; ask your hostel for the current figure.
    </Banner>
  );
}
