import type { Prisma } from '../generated/client.js';

export type HostelState = 'ONBOARDING' | 'ACTIVE' | 'SUSPENDED' | 'DISABLED';

export const stateOf = (o: {
  status: string;
  suspendedAt: Date | null;
  pendingActivation: boolean;
}): HostelState =>
  o.status !== 'ACTIVE'
    ? 'DISABLED'
    : o.suspendedAt
      ? 'SUSPENDED'
      : o.pendingActivation
        ? 'ONBOARDING'
        : 'ACTIVE';

export const STATE_FILTER: Record<HostelState, Prisma.OrganizationWhereInput> = {
  DISABLED: { status: 'DISABLED' },
  SUSPENDED: { status: 'ACTIVE', suspendedAt: { not: null } },
  ONBOARDING: { status: 'ACTIVE', suspendedAt: null, pendingActivation: true },
  ACTIVE: { status: 'ACTIVE', suspendedAt: null, pendingActivation: false },
};
