// Give an existing user a new random temporary password and end all of their sessions.
//   node --import tsx scripts/ops/reset-password.ts --confirm-target host:port/db --email a@b.in
import { PasswordHasher } from '../../apps/api/src/auth/password-hasher.js';
import {
  TEMP_PASSWORD_HOURS,
  audit,
  connect,
  fail,
  normalizeEmail,
  parseOpsArgs,
  randomTemporaryPassword,
  showOnce,
} from './ops-lib.js';

const args = parseOpsArgs({ email: { type: 'string' } });
const email = normalizeEmail(args.email);
const { client } = await connect(args);
const temporary = randomTemporaryPassword();
const passwordHash = await new PasswordHasher().hash(temporary);
try {
  await client.query('BEGIN');
  const user = await client.query(
    `SELECT id, status FROM users WHERE login_identifier = $1 FOR UPDATE`,
    [email],
  );
  if (!user.rowCount) fail('no user has this e-mail address');
  const userId = user.rows[0].id as string;
  await client.query(
    `UPDATE users SET password_hash = $2, password_change_required = true,
       temporary_password_expires_at = now() + make_interval(hours => $3), temporary_password_used_at = NULL,
       updated_at = now()
     WHERE id = $1`,
    [userId, passwordHash, TEMP_PASSWORD_HOURS],
  );
  const revoked = await client.query(
    `UPDATE sessions SET revoked_at = now(), revoked_reason = 'password_reset' WHERE user_id = $1 AND revoked_at IS NULL`,
    [userId],
  );
  // Clear sign-in locks so the user can use the new temporary password. Locks are keyed by a hash of account and source
  // address, so one account's cannot be picked out: all account locks are cleared. Per-address limits stay.
  await client.query(
    `UPDATE login_throttles SET failures = 0, locked_until = NULL, updated_at = now() WHERE scope = 'IDENTIFIER'`,
  );
  const org = await client.query(
    `SELECT organization_id FROM memberships WHERE user_id = $1 ORDER BY status, created_at LIMIT 1`,
    [userId],
  );
  await audit(client, 'auth.password.reset', {
    organizationId: org.rows[0]?.organization_id ?? null,
    targetUserId: userId,
    metadata: { revokedSessions: revoked.rowCount },
  });
  await client.query('COMMIT');
  console.log(`Password reset for ${email}; ${revoked.rowCount} active session(s) ended.`);
  showOnce(email, temporary);
} catch (error) {
  await client.query('ROLLBACK').catch(() => undefined);
  throw error;
} finally {
  await client.end();
}
