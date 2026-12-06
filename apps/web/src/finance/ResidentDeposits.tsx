import { useState } from 'react';
import { opsApi, type Booking } from '../ops/opsApi';
import { Field } from '../ops/ui';
import { LoadingState, ErrorState, useAsync } from './shared';
import { SecurityDeposit } from './SecurityDeposit';
export function ResidentDeposits({ residentId }: { residentId: string }) {
  const [selected, setSelected] = useState('');
  const query = useAsync(async () => {
    const items: Booking[] = [];
    for (let page = 1; ; page++) {
      const batch = await opsApi.bookings.list({ residentId, page, limit: 100 });
      items.push(...batch.items);
      if (page >= batch.totalPages) return items;
    }
  }, [residentId]);
  if (query.loading) return <LoadingState label="Loading resident deposits…" />;
  if (query.error) return <ErrorState message={query.error} onRetry={query.reload} />;
  if (!query.data?.length) return <p>No bookings available for a security deposit.</p>;
  const id = query.data.some((b) => b.id === selected) ? selected : query.data[0]!.id;
  return (
    <>
      <Field label="Deposit booking (includes past and cancelled bookings)">
        <select value={id} onChange={(e) => setSelected(e.target.value)}>
          {query.data.map((b) => (
            <option value={b.id} key={b.id}>
              {b.startDate.slice(0, 10)} – {b.endDate?.slice(0, 10) ?? 'Open-ended'} · {b.status} ·{' '}
              {b.id.slice(0, 8)}
            </option>
          ))}
        </select>
      </Field>
      <SecurityDeposit key={id} bookingId={id} />
    </>
  );
}
