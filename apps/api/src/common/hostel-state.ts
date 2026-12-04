/** What a hostel's platform state allows. One definition, so sign-in, registration and billing cannot drift apart. */
export interface HostelState {
  readonly suspendedAt?: Date | null;
  readonly pendingActivation?: boolean;
}

/** Suspended: owners and managers are shut out; residents may only read. Nothing is deleted. */
export const isSuspended = (hostel: HostelState): boolean => Boolean(hostel.suspendedAt);

/** New registrations and automatic rent invoices need an activated hostel that is not suspended. */
export const acceptsNewBusiness = (hostel: HostelState): boolean =>
  !isSuspended(hostel) && !hostel.pendingActivation;
