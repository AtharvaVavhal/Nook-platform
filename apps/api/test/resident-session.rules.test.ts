import assert from 'node:assert/strict';
import test from 'node:test';
import type { PrismaService } from '../src/database/prisma.service.js';
import { ResidentSessionService } from '../src/resident-auth/resident-session.service.js';
import { PORTAL_ELIGIBLE, RESIDENT_SESSION_IDLE_MS } from '../src/resident-auth/policy.js';

function fixture() {
  const now = Date.now();
  return {
    id: 'session-a',
    accountId: 'account-a',
    organizationId: 'org-a',
    revokedAt: null as Date | null,
    idleExpiresAt: new Date(now + 60_000),
    absoluteExpiresAt: new Date(now + 120_000),
    account: {
      id: 'account-a',
      organizationId: 'org-a',
      status: 'ACTIVE',
      organization: {
        id: 'org-a',
        name: 'Synthetic organisation',
        status: 'ACTIVE',
        disabledModules: [],
      },
      resident: {
        id: 'resident-a',
        firstName: 'Synthetic',
        lastName: 'Resident',
        status: 'ACTIVE',
      },
    },
  };
}

test('session renewal refuses revocation or expiry that wins after the initial read', async () => {
  let writes = 0;
  const service = new ResidentSessionService({
    db: {
      residentSession: {
        findUnique: async () => fixture(),
        updateMany: async () => {
          writes++;
          return { count: 0 };
        },
      },
    },
  } as unknown as PrismaService);
  assert.equal(await service.authenticate('synthetic-session-secret'), null);
  assert.equal(writes, 1);
});

test('session renewal checks revocation, both expiries and current eligibility at the write, and caps idle expiry', async () => {
  const row = fixture();
  let writes = 0;
  const service = new ResidentSessionService({
    db: {
      residentSession: {
        findUnique: async () => row,
        updateMany: async (query: {
          where: {
            id: string;
            revokedAt: null;
            idleExpiresAt: { gt: Date };
            absoluteExpiresAt: { gt: Date };
            account: unknown;
          };
          data: { lastSeenAt: Date; idleExpiresAt: Date };
        }) => {
          writes++;
          assert.equal(query.where.id, row.id);
          assert.equal(query.where.revokedAt, null);
          assert.ok(query.where.idleExpiresAt.gt instanceof Date);
          assert.equal(
            query.where.absoluteExpiresAt.gt.getTime(),
            query.where.idleExpiresAt.gt.getTime(),
          );
          assert.deepEqual(query.where.account, PORTAL_ELIGIBLE);
          assert.equal(
            query.data.idleExpiresAt.getTime(),
            Math.min(
              query.data.lastSeenAt.getTime() + RESIDENT_SESSION_IDLE_MS,
              row.absoluteExpiresAt.getTime(),
            ),
          );
          return { count: 1 };
        },
      },
    },
  } as unknown as PrismaService);
  const auth = await service.authenticate('synthetic-session-secret');
  assert.equal(auth?.organizationId, row.organizationId);
  assert.equal(auth?.residentId, row.account.resident.id);
  assert.equal(writes, 1);
});

for (const reason of [
  'revoked',
  'idle',
  'absolute',
  'account',
  'organisation',
  'resident',
  'tenant',
] as const) {
  test(`session refuses ${reason} before renewal`, async () => {
    const row = fixture();
    if (reason === 'revoked') row.revokedAt = new Date();
    if (reason === 'idle') row.idleExpiresAt = new Date(0);
    if (reason === 'absolute') row.absoluteExpiresAt = new Date(0);
    if (reason === 'account') row.account.status = 'SUSPENDED';
    if (reason === 'organisation') row.account.organization.status = 'INACTIVE';
    if (reason === 'resident') row.account.resident.status = 'INACTIVE';
    if (reason === 'tenant') row.organizationId = 'other-org';
    const service = new ResidentSessionService({
      db: {
        residentSession: {
          findUnique: async () => row,
          updateMany: async (query: { data: { revokedReason?: string } }) => {
            assert.equal(
              query.data.revokedReason,
              'PORTAL_INELIGIBLE',
              'only revocation is permitted',
            );
            return { count: 1 };
          },
        },
      },
    } as unknown as PrismaService);
    assert.equal(await service.authenticate('synthetic-session-secret'), null);
  });
}
