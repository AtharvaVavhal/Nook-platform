// Superadmin accounts. The ONLY way one is created: the running API's database role cannot insert into platform_admins.
//   node --import tsx scripts/ops/platform-admin.ts <create|reset|disable|enable> --confirm-target host:port/db \
//        --email a@b.in [--name "Full Name"]
// create and reset print a temporary password once. reset also removes the second factor and recovery codes.
// Every action ends that administrator's sessions and writes an audit row.
import { randomUUID } from 'node:crypto';
import { userInfo } from 'node:os';
import { PasswordHasher } from '../../apps/api/src/auth/password-hasher.js';
import {
  TEMP_PASSWORD_HOURS,
  connect,
  fail,
  normalizeEmail,
  parseOpsArgs,
  randomTemporaryPassword,
  showOnce,
} from './ops-lib.js';

const command = process.argv[2] ?? '';
if (!['create', 'reset', 'disable', 'enable'].includes(command)) {
  fail('first argument must be create, reset, disable or enable');
}
process.argv.splice(2, 1);
const args = parseOpsArgs({ email: { type: 'string' }, name: { type: 'string' } });
const email = normalizeEmail(args.email);
const name = (args.name ?? '').trim();
if (command === 'create' && (name.length < 1 || name.length > 100)) {
  fail('--name is required (1 to 100 characters)');
}

const { client } = await connect(args);
const temporary =
  command === 'create' || command === 'reset' ? randomTemporaryPassword(24) : undefined;
const passwordHash = temporary ? await new PasswordHasher().hash(temporary) : undefined;
try {
  await client.query('BEGIN');
  const existing = await client.query(
    'SELECT id FROM platform_admins WHERE email = $1 FOR UPDATE',
    [email],
  );
  let id: string = existing.rows[0]?.id;
  if (command === 'create') {
    if (id) fail('that platform administrator already exists; use reset');
    id = (
      await client.query(
        `INSERT INTO platform_admins (email, display_name, password_hash, temporary_password_expires_at)
         VALUES ($1, $2, $3, now() + make_interval(hours => $4)) RETURNING id`,
        [email, name, passwordHash, TEMP_PASSWORD_HOURS],
      )
    ).rows[0].id;
  } else {
    if (!id) fail('no platform administrator with that e-mail');
    if (command === 'reset') {
      await client.query(
        `UPDATE platform_admins SET password_hash = $2, password_change_required = true,
           temporary_password_expires_at = now() + make_interval(hours => $3), temporary_password_used_at = NULL,
           totp_secret_enc = NULL, totp_enrolled_at = NULL, totp_last_step = NULL, updated_at = now()
         WHERE id = $1`,
        [id, passwordHash, TEMP_PASSWORD_HOURS],
      );
      await client.query(
        'UPDATE platform_recovery_codes SET used_at = now() WHERE platform_admin_id = $1 AND used_at IS NULL',
        [id],
      );
    } else {
      await client.query(
        'UPDATE platform_admins SET status = $2, updated_at = now() WHERE id = $1',
        [id, command === 'disable' ? 'DISABLED' : 'ACTIVE'],
      );
    }
    await client.query(
      `UPDATE platform_sessions SET revoked_at = now(), revoked_reason = $2
       WHERE platform_admin_id = $1 AND revoked_at IS NULL`,
      [id, `operator_${command}`],
    );
  }
  await client.query(
    `INSERT INTO audit_events (platform_admin_id, action, target_type, target_id, request_id, metadata)
     VALUES (NULL, $1, 'platform_admin', $2, $3, $4)`,
    [
      `platform.admin.${command}`,
      id,
      randomUUID(),
      JSON.stringify({ result: 'success', via: 'ops-script', operator: userInfo().username }),
    ],
  );
  await client.query('COMMIT');
  console.log(`${command}: done for ${email}.`);
  if (temporary) showOnce(email, temporary);
} catch (error) {
  await client.query('ROLLBACK').catch(() => undefined);
  throw error;
} finally {
  await client.end();
}
