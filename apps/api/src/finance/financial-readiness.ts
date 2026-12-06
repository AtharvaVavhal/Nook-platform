import { ConflictException } from '@nestjs/common';
export function assertFinanciallyReady(
  booking: {
    financialSetupPending?: boolean;
    monthlyPrice?: unknown;
    billingFromMonth?: Date | null;
  },
  periodStart: Date,
): void {
  if (
    booking.financialSetupPending ||
    (booking.billingFromMonth && periodStart < booking.billingFromMonth)
  )
    throw new ConflictException({
      code: 'FINANCIAL_SETUP_PENDING',
      message: 'Financial setup pending or billing month not authorized',
    });
}
