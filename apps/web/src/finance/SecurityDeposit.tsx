import { DepositSection } from '../ops/Deposit';
export function SecurityDeposit({ bookingId }: { bookingId: string; onChanged?: () => void }) {
  return <DepositSection bookingId={bookingId} />;
}
