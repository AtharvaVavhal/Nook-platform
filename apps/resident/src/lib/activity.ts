import type { Invoice, Payment } from '../api/types.js';

export type Activity =
  | { kind: 'payment'; at: string; item: Payment }
  | { kind: 'invoice'; at: string; item: Invoice };

/**
 * Newest first by date. This is ordering only: it compares the dates the server sent as text and never touches an amount.
 * ISO date strings sort correctly as text; an item with no usable date sorts last rather than being dropped.
 */
export function mergeActivity(payments: Payment[], invoices: Invoice[], count: number): Activity[] {
  const all: Activity[] = [
    ...payments.map((item): Activity => ({ kind: 'payment', at: item.paidAt ?? '', item })),
    ...invoices.map(
      (item): Activity => ({ kind: 'invoice', at: item.issuedAt ?? item.dueDate ?? '', item }),
    ),
  ];
  return all.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)).slice(0, count);
}
