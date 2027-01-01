import { formatDate } from '../finance/financeFormat';
import { Tag } from '../ops/ui';
import type { Dashboard, Tenants } from './dashboardApi';
import {
  ADMISSION_STATUS_LABELS,
  formatInstantIst,
  plural,
  placeText,
  recentWindowText,
  upcomingWindowText,
} from './dashboardRules';
import { DataTable, NoAccess, Panel } from './Panel';

/** Tenant lifecycle: who is here, who is about to arrive or leave, and who is past their booking end date. */
export function MovementsPanel({
  tenants,
  departures,
  windows,
}: {
  tenants: Tenants | null;
  departures: Dashboard['departures'] | undefined;
  windows: Dashboard['windows'];
}) {
  if (!tenants) {
    return (
      <Panel id="dash-tenants" title="Arrivals and departures" wide>
        <NoAccess />
      </Panel>
    );
  }
  const upcoming = upcomingWindowText(windows);
  const recent = recentWindowText(windows);
  return (
    <Panel
      id="dash-tenants"
      title="Arrivals and departures"
      note={`Upcoming covers ${upcoming}. Recent covers ${recent}.`}
      wide
    >
      <h3 className="dash-sub" id="dash-departures" tabIndex={-1}>
        Upcoming departures{departures ? ` (${departures.count})` : ''} · {upcoming}
      </h3>
      <p className="fin-hint">Residents whose vacating notice is approved or waived.</p>
      {departures ? (
        <DataTable
          caption="Residents with a confirmed departure"
          head={['Resident', 'Bed', 'Leaving', 'Notice']}
          empty="No confirmed departures in this period."
          count={departures.count}
          rows={departures.items.map((item) => ({
            key: item.noticeId,
            cells: [
              item.residentName,
              placeText(item),
              formatDate(item.departureDate),
              <span key="s" className="dash-tags">
                <span className="money-pill money-pill-ok">
                  {item.status === 'WAIVED' ? 'Waived' : 'Approved'}
                </span>
                {item.changeRequested ? <Tag>Change requested</Tag> : null}
                {item.withdrawalRequested ? <Tag>Withdrawal requested</Tag> : null}
              </span>,
            ],
          }))}
        />
      ) : departures === null ? (
        <NoAccess />
      ) : (
        <p className="fin-state fin-state-error" role="alert">
          Departures are unavailable. Refresh to try again.
        </p>
      )}

      <h3 className="dash-sub">
        Upcoming check-ins{tenants.upcomingCheckIns ? ` (${tenants.upcomingCheckIns.count})` : ''} ·{' '}
        {upcoming}
      </h3>
      {tenants.upcomingCheckIns ? (
        <DataTable
          caption="Confirmed bookings starting soon that have not checked in"
          head={['Resident', 'Bed', 'Starts', 'Admission']}
          empty="No check-ins expected in this period."
          count={tenants.upcomingCheckIns.count}
          rows={tenants.upcomingCheckIns.items.map((item) => ({
            key: item.bookingId,
            cells: [
              item.residentName,
              placeText(item),
              formatDate(item.startDate),
              item.admissionStatus ? ADMISSION_STATUS_LABELS[item.admissionStatus] : '—',
            ],
          }))}
        />
      ) : (
        <NoAccess />
      )}

      <h3 className="dash-sub">
        Bookings ending soon ({tenants.upcomingCheckOuts.count}) · {upcoming}
      </h3>
      <p className="fin-hint">
        Booking end dates, not notices, so not counted as departures. A booking that ends today is
        listed here.
      </p>
      <DataTable
        caption="Residents whose booking ends soon"
        head={['Resident', 'Bed', 'Booking ends']}
        empty="No bookings end in this period."
        count={tenants.upcomingCheckOuts.count}
        rows={tenants.upcomingCheckOuts.items.map((item) => ({
          key: item.checkInId,
          cells: [item.residentName, placeText(item), formatDate(item.endDate)],
        }))}
      />

      <h3 className="dash-sub">Past end date ({tenants.pastEndDate.count})</h3>
      <p className="fin-hint">Still checked in after their booking end date.</p>
      <DataTable
        caption="Residents still checked in after their booking end date"
        head={['Resident', 'Bed', 'Booking ended', 'Days past']}
        empty="Nobody is past their booking end date."
        count={tenants.pastEndDate.count}
        rows={tenants.pastEndDate.items.map((item) => ({
          key: item.checkInId,
          cells: [
            item.residentName,
            placeText(item),
            formatDate(item.endDate),
            <Tag key="d">{plural(item.daysPast, 'day')}</Tag>,
          ],
        }))}
      />

      <h3 className="dash-sub">Recent admissions · {recent}</h3>
      {tenants.recentAdmissions ? (
        <DataTable
          caption="Admitted residents by admission date"
          head={['Resident', 'Bed', 'Admission date']}
          empty="No admissions dated in this period."
          rows={tenants.recentAdmissions.map((item) => ({
            key: item.admissionId,
            cells: [item.residentName, placeText(item), formatDate(item.admissionDate)],
          }))}
        />
      ) : (
        <NoAccess />
      )}

      <h3 className="dash-sub">Recent departures · {recent}</h3>
      <DataTable
        caption="Residents who checked out recently"
        head={['Resident', 'Bed', 'Checked out']}
        empty="Nobody checked out in this period."
        rows={tenants.recentDepartures.map((item) => ({
          key: item.checkOutId,
          cells: [item.residentName, placeText(item), formatInstantIst(item.checkOutAt)],
        }))}
      />
    </Panel>
  );
}
