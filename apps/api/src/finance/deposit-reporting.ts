import { BadRequestException } from '@nestjs/common';
import { Prisma } from '../generated/client.js';
import { parsePagination } from '../common/ids.js';

export const DEPOSIT_STATUSES = [
  'NOT_REQUIRED',
  'NOT_COLLECTED',
  'PARTIALLY_COLLECTED',
  'HELD',
  'REFUND_PENDING',
  'SETTLED',
] as const;
export function depositStatus(
  d: {
    requiredAmount: Prisma.Decimal;
    collectedAmount: Prisma.Decimal;
    deductedAmount: Prisma.Decimal;
    refundedAmount: Prisma.Decimal;
  },
  ended: boolean,
) {
  const held = d.collectedAmount.minus(d.deductedAmount).minus(d.refundedAmount);
  if (held.gt(0))
    return ended
      ? 'REFUND_PENDING'
      : d.collectedAmount.lt(d.requiredAmount)
        ? 'PARTIALLY_COLLECTED'
        : 'HELD';
  return d.collectedAmount.gt(0)
    ? 'SETTLED'
    : d.requiredAmount.isZero()
      ? 'NOT_REQUIRED'
      : 'NOT_COLLECTED';
}
export function depositReportQuery(raw: unknown) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw))
    throw new BadRequestException('Invalid deposit filters');
  const q = raw as Record<string, unknown>;
  if (Object.keys(q).some((k) => !['search', 'status', 'page', 'limit'].includes(k)))
    throw new BadRequestException('Unsupported deposit filter');
  if (q.search !== undefined && (typeof q.search !== 'string' || q.search.length > 100))
    throw new BadRequestException('Search must be at most 100 characters');
  if (
    q.status !== undefined &&
    q.status !== '' &&
    !DEPOSIT_STATUSES.includes(q.status as (typeof DEPOSIT_STATUSES)[number])
  )
    throw new BadRequestException('Choose a supported deposit status');
  return {
    ...parsePagination(q.page, q.limit),
    search: (q.search as string | undefined)?.trim() || '',
    status: (q.status as string | undefined) || '',
  };
}
export type DepositReportRow = {
  id: string;
  bookingId: string;
  residentId: string;
  residentName: string;
  hostelName: string;
  bedLabel: string;
  requiredAmount: string;
  collectedAmount: string;
  outstandingCollection: string;
  heldBalance: string;
  deductedAmount: string;
  refundedAmount: string;
  settlementStatus: string;
};
export type DepositReport = {
  totals: Record<string, string>;
  movements: Record<string, string | number>;
  items: DepositReportRow[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
};

/** One SQL snapshot: totals include all configured accounts; search/status affect records only. */
export async function readDepositReport(
  tx: Prisma.TransactionClient,
  organizationId: string,
  raw: unknown,
): Promise<DepositReport> {
  const { page, limit, search, status } = depositReportQuery(raw);
  const [result] = await tx.$queryRaw<
    {
      totals: Record<string, string>;
      movements: Record<string, string | number>;
      items: DepositReportRow[];
      total: number;
    }[]
  >(Prisma.sql`
    WITH base AS (
      SELECT d.*, b.resident_id, r.first_name || ' ' || r.last_name AS resident_name,
        p.name AS hostel_name, room.label || ' / ' || bed.label AS bed_label,
        d.required_amount - d.collected_amount AS outstanding,
        d.collected_amount - d.deducted_amount - d.refunded_amount AS held,
        b.status = 'CANCELLED' OR (EXISTS (SELECT 1 FROM check_ins c WHERE c.organization_id=d.organization_id AND c.booking_id=d.booking_id) AND NOT EXISTS (SELECT 1 FROM check_ins c WHERE c.organization_id=d.organization_id AND c.booking_id=d.booking_id AND c.status <> 'CHECKED_OUT'))
          OR EXISTS (SELECT 1 FROM admissions a WHERE a.organization_id=d.organization_id AND a.booking_id=d.booking_id AND a.status='CANCELLED') AS ended
      FROM resident_deposits d
      JOIN bookings b ON b.id=d.booking_id AND b.organization_id=d.organization_id
      JOIN residents r ON r.id=b.resident_id AND r.organization_id=d.organization_id
      JOIN beds bed ON bed.id=b.bed_id AND bed.organization_id=d.organization_id
      JOIN rooms room ON room.id=bed.room_id AND room.organization_id=d.organization_id
      JOIN floors f ON f.id=room.floor_id AND f.organization_id=d.organization_id
      JOIN properties p ON p.id=f.property_id AND p.organization_id=d.organization_id
      WHERE d.organization_id=${organizationId}::uuid
    ), accounts AS (
      SELECT *, CASE WHEN held>0 AND ended THEN 'REFUND_PENDING' WHEN held>0 AND collected_amount<required_amount THEN 'PARTIALLY_COLLECTED'
        WHEN held>0 THEN 'HELD' WHEN collected_amount>0 THEN 'SETTLED' WHEN required_amount=0 THEN 'NOT_REQUIRED' ELSE 'NOT_COLLECTED' END AS settlement_status FROM base
    ), filtered AS (
      SELECT * FROM accounts WHERE (${status}='' OR settlement_status=${status})
        AND (${search}='' OR strpos(lower(resident_name || ' ' || hostel_name || ' ' || bed_label || ' ' || booking_id::text), lower(${search}))>0)
    ), paged AS (SELECT * FROM filtered ORDER BY resident_name,booking_id LIMIT ${limit} OFFSET ${(page - 1) * limit}),
    ledger AS (
      SELECT t.*, EXISTS (SELECT 1 FROM deposit_transactions rev WHERE rev.organization_id=t.organization_id AND rev.reverses_transaction_id=t.id) AS reversed, t.opening_effective_date IS NOT NULL AS opening
      FROM deposit_transactions t JOIN accounts d ON d.id=t.deposit_id AND d.organization_id=t.organization_id
    )
    SELECT (SELECT jsonb_build_object(
      'requiredAmount', COALESCE(sum(required_amount),0)::text,'collectedAmount',COALESCE(sum(collected_amount),0)::text,
      'outstandingCollection',COALESCE(sum(outstanding),0)::text,'heldBalance',COALESCE(sum(held),0)::text,
      'deductedAmount',COALESCE(sum(deducted_amount),0)::text,'refundedAmount',COALESCE(sum(refunded_amount),0)::text,
      'pendingRefunds',COALESCE(sum(CASE WHEN settlement_status='REFUND_PENDING' THEN held ELSE 0 END),0)::text,
      'accountCount',count(*)::text,'pendingRefundCount',count(*) FILTER(WHERE settlement_status='REFUND_PENDING')::text) FROM accounts) AS totals,
      (SELECT jsonb_build_object(
        'openingBalances',COALESCE(sum(amount) FILTER(WHERE reverses_transaction_id IS NULL AND type='COLLECTION' AND opening AND NOT reversed),0)::text,
        'newCollections',COALESCE(sum(amount) FILTER(WHERE reverses_transaction_id IS NULL AND type='COLLECTION' AND NOT opening AND NOT reversed),0)::text,
        'grossNewCollections',COALESCE(sum(amount) FILTER(WHERE reverses_transaction_id IS NULL AND type='COLLECTION' AND NOT opening),0)::text,
        'grossRefunds',COALESCE(sum(amount) FILTER(WHERE reverses_transaction_id IS NULL AND type='REFUND'),0)::text,
        'reversedCollections',COALESCE(sum(amount) FILTER(WHERE reverses_transaction_id IS NULL AND type='COLLECTION' AND reversed),0)::text,
        'reversedRefunds',COALESCE(sum(amount) FILTER(WHERE reverses_transaction_id IS NULL AND type='REFUND' AND reversed),0)::text,
        'reversalCount',count(*) FILTER(WHERE reverses_transaction_id IS NOT NULL)) FROM ledger) AS movements,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id',id,'bookingId',booking_id,'residentId',resident_id,'residentName',resident_name,'hostelName',hostel_name,'bedLabel',bed_label,
        'requiredAmount',required_amount::text,'collectedAmount',collected_amount::text,'outstandingCollection',outstanding::text,'heldBalance',held::text,'deductedAmount',deducted_amount::text,'refundedAmount',refunded_amount::text,'settlementStatus',settlement_status) ORDER BY resident_name,booking_id) FROM paged),'[]'::jsonb) AS items,
      (SELECT count(*)::int FROM filtered) AS total
  `);
  if (!result) throw new Error('Deposit report snapshot unavailable');
  for (const [key, value] of Object.entries(result.totals))
    if (!key.endsWith('Count')) result.totals[key] = new Prisma.Decimal(value).toFixed(2);
  for (const [key, value] of Object.entries(result.movements))
    if (!key.endsWith('Count')) result.movements[key] = new Prisma.Decimal(value).toFixed(2);
  return { ...result, page, limit, totalPages: Math.ceil(result.total / limit) };
}
