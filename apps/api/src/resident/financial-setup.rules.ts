/** Pure rules for the financial setup tracker and its spreadsheet. No I/O. */

/** The same columns, in the same order, as scripts/ops/financial-setup-import.mjs (a test keeps them equal). */
export const SHEET_COLUMNS = [
  'booking_id',
  'resident_id',
  'resident_name',
  'floor',
  'room',
  'bed',
  'monthly_rent',
  'deposit_required',
  'deposit_held',
  'opening_dues',
  'opening_balance_date',
  'dues_reference',
  'first_billing_month',
  'rent_due_day',
  'no_rent_collected_from_first_month',
] as const;

export interface SheetRow {
  bookingId: string;
  residentId: string;
  residentName: string;
  floorLabel: string;
  roomLabel: string;
  bedLabel: string;
}

/**
 * One CSV cell that a spreadsheet will show as text. Names and labels are typed by people, so anything a spreadsheet
 * could read as a formula gets a leading apostrophe, including after spaces and with full-width signs.
 */
export function sheetCell(value: string): string {
  const risky = /^[\t\r\n]/.test(value) || /^\s*[=+\-@＝＋－＠]/.test(value);
  return `"${(risky ? `'${value}` : value).replaceAll('"', '""')}"`;
}

/** Identity columns filled, every amount and the billing month blank, due day 5. */
export function setupSheet(rows: SheetRow[]): string {
  const lines = rows.map((row) => {
    const values: Partial<Record<(typeof SHEET_COLUMNS)[number], string>> = {
      booking_id: row.bookingId,
      resident_id: row.residentId,
      resident_name: row.residentName,
      floor: row.floorLabel,
      room: row.roomLabel,
      bed: row.bedLabel,
      rent_due_day: '5',
    };
    return SHEET_COLUMNS.map((column) => sheetCell(values[column] ?? '')).join(',');
  });
  return [SHEET_COLUMNS.map(sheetCell).join(','), ...lines].join('\r\n') + '\r\n';
}
