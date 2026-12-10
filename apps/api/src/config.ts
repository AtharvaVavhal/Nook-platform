import { readFileSync } from 'node:fs';

export interface RuntimeConfig {
  readonly appEnv: 'development' | 'test' | 'production';
  readonly port: number;
  readonly webOrigin: string;
  readonly secureCookies: boolean;
  /**
   * How many reverse proxies sit between the internet and this process (Express `trust proxy`). The client
   * address used for sign-in throttling comes from X-Forwarded-For only to that depth. 0 means "none".
   */
  readonly trustProxyHops: number;
  /** Minimum severity written to the log (LOG_LEVEL): debug, info, warn or error. */
  readonly logLevel: 'debug' | 'info' | 'warn' | 'error';
  /** Sentry DSN (SENTRY_DSN). Absent means error reporting is off. It is a secret: never log or print it. */
  readonly sentryDsn?: string;
  /** Sentry environment tag (SENTRY_ENVIRONMENT), default: APP_ENV. */
  readonly sentryEnvironment: string;
  readonly databaseUrl?: string;
  /**
   * Origin of the resident portal (RESIDENT_WEB_ORIGIN). Absent means the resident portal is switched off: every resident
   * sign-in route answers 404. When present it must differ from WEB_ORIGIN and RESIDENT_OTP_SECRET must be set.
   */
  readonly residentWebOrigin?: string;
  /** Origin of the Superadmin app (PLATFORM_WEB_ORIGIN). Absent means every platform route answers 404. */
  readonly platformWebOrigin?: string;
  /** 32-byte key (PLATFORM_MFA_KEY, base64) that encrypts TOTP secrets. A secret: never log it. */
  readonly platformMfaKey?: Buffer;
  /**
   * PLATFORM_MANAGEMENT_ENABLED. Off unless it is exactly `true`. While off, every route that creates or changes an organization,
   * owner or staff account (and every route that reads staff accounts) answers 404, even to a signed-in platform administrator.
   * Sign-in, MFA, password, recovery codes, sessions and sign-out are not management and always work.
   */
  readonly platformManagementEnabled?: boolean;
  /** Key for the one-way OTP and rate-limit hashes (RESIDENT_OTP_SECRET, at least 32 characters). A secret: never log it. */
  readonly residentOtpSecret?: string;
  /**
   * SMS provider adapter selected by RESIDENT_SMS_PROVIDER. `mock` is refused in production; `renflair-whatsapp` is a live provider,
   * refused when APP_ENV=test and, in development, only with RESIDENT_ALLOW_LIVE_PROVIDER_IN_DEVELOPMENT=1.
   */
  readonly residentSmsProvider?: 'disabled' | 'mock' | 'renflair-whatsapp';
  /** Secret API key for the temporary Renflair WhatsApp adapter. */
  readonly residentRenflairWhatsappApiKey?: string;
}

const LOG_LEVEL_NAMES = ['debug', 'info', 'warn', 'error'] as const;

/** LOG_LEVEL, validated. Default: info (warn under test, to keep test output readable). */
export function parseLogLevel(
  raw: string | undefined,
  appEnv: string,
): (typeof LOG_LEVEL_NAMES)[number] {
  if (raw === undefined || raw.trim() === '') return appEnv === 'test' ? 'warn' : 'info';
  const value = raw.trim().toLowerCase();
  if (!(LOG_LEVEL_NAMES as readonly string[]).includes(value)) {
    throw new Error(`LOG_LEVEL must be one of ${LOG_LEVEL_NAMES.join(', ')}.`);
  }
  return value as (typeof LOG_LEVEL_NAMES)[number];
}

/**
 * A Sentry DSN looks like https://<public key>@<host>/<project id>. Anything else is a configuration mistake, caught at
 * start-up. The error message never contains the value.
 */
export function parseSentryDsn(raw: string | undefined): string | undefined {
  if (raw === undefined || raw.trim() === '') return undefined;
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error('SENTRY_DSN must be a Sentry DSN such as https://<key>@<host>/<project>.');
  }
  if (url.protocol !== 'https:' || !url.username || !/^\/\d+$/.test(url.pathname)) {
    throw new Error('SENTRY_DSN must be a Sentry DSN such as https://<key>@<host>/<project>.');
  }
  return raw.trim();
}

export function parseSentryEnvironment(raw: string | undefined, appEnv: string): string {
  if (raw === undefined || raw.trim() === '') return appEnv;
  const value = raw.trim();
  if (!/^[A-Za-z0-9_-]{1,32}$/.test(value)) {
    throw new Error('SENTRY_ENVIRONMENT must be 1 to 32 letters, digits, "-" or "_".');
  }
  return value;
}

const MAX_PROXY_HOPS = 5;

/**
 * An explicit, bounded hop count. In production it must be stated: left at 0 behind a proxy, every visitor shares
 * the proxy's address and one burst of failed sign-ins would lock everybody out; left too high, a client could
 * forge its own address.
 */
export function parseTrustProxyHops(raw: string | undefined, appEnv: string): number {
  if (raw === undefined || raw.trim() === '') {
    if (appEnv === 'production') {
      throw new Error(
        'TRUST_PROXY_HOPS must be set in production (the number of reverse proxies in front of the API).',
      );
    }
    return 0;
  }
  if (!/^\d+$/.test(raw.trim()) || Number(raw) > MAX_PROXY_HOPS) {
    throw new Error(`TRUST_PROXY_HOPS must be a whole number between 0 and ${MAX_PROXY_HOPS}.`);
  }
  return Number(raw);
}

export function parsePort(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return 3000;
  if (!/^\d+$/.test(raw)) throw new Error('PORT must be an integer between 1 and 65535.');
  const port = Number(raw);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535.');
  }
  return port;
}

/** Hosts that never leave the machine; a plaintext hop to them is not a network connection. */
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Production database connections must be authenticated TLS. This fails closed: anything that could silently end
 * up unencrypted or unauthenticated is refused at start-up. Messages name the parameter, never a value.
 *
 * Accepted: `sslmode=verify-full`, or `sslmode=verify-ca` together with `uselibpqcompat=true` and a readable
 * `sslrootcert` PEM file (the pinned CA). The node-postgres driver treats `require`, `prefer` and (without
 * `uselibpqcompat=true`) `verify-ca` as `verify-full`, and `uselibpqcompat=true&sslmode=require` as "encrypt but do
 * not authenticate", so only the two explicit modes are allowed and `require` is refused to avoid depending on that.
 * Refused: no `sslmode` (the driver then connects in plaintext), `disable`, `allow`, `prefer`, `require`,
 * `no-verify`, repeated or `ssl`/`sslaccept` parameters, and an unreadable or non-PEM CA file.
 * Loopback hosts are exempt (CI runs the API against a local database).
 */
const checkedDatabaseUrls = new Set<string>();
export function assertAuthenticatedDatabaseTls(
  raw: string,
  readFile: (path: string) => string = (path) => readFileSync(path, 'utf8'),
): void {
  if (checkedDatabaseUrls.has(raw)) return;
  const url = new URL(raw);
  if (LOOPBACK_HOSTS.has(url.hostname.toLowerCase())) {
    checkedDatabaseUrls.add(raw);
    return;
  }
  const params = url.searchParams;
  for (const name of ['sslmode', 'sslrootcert', 'uselibpqcompat']) {
    if (params.getAll(name).length > 1) {
      throw new Error(`DATABASE_URL must not repeat the ${name} parameter.`);
    }
  }
  if (params.has('ssl') || params.has('sslaccept')) {
    throw new Error('DATABASE_URL must not contain the ssl or sslaccept parameters in production.');
  }
  const mode = params.get('sslmode');
  if (mode !== 'verify-ca' && mode !== 'verify-full') {
    throw new Error(
      'DATABASE_URL must set sslmode=verify-ca or sslmode=verify-full in production (plaintext and unauthenticated TLS are refused).',
    );
  }
  const caPath = params.get('sslrootcert');
  if (mode === 'verify-ca') {
    if (params.get('uselibpqcompat') !== 'true') {
      throw new Error(
        'DATABASE_URL with sslmode=verify-ca must also set uselibpqcompat=true so the pinned CA is verified.',
      );
    }
    if (!caPath) {
      throw new Error(
        'DATABASE_URL with sslmode=verify-ca must set sslrootcert to the pinned CA file.',
      );
    }
  }
  if (caPath) {
    let pem: string;
    try {
      pem = readFile(caPath);
    } catch {
      throw new Error(
        'The CA file named by the DATABASE_URL sslrootcert parameter cannot be read.',
      );
    }
    if (!/-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----/.test(pem)) {
      throw new Error(
        'The CA file named by the DATABASE_URL sslrootcert parameter is not a PEM certificate.',
      );
    }
  }
  checkedDatabaseUrls.add(raw);
}

export function parseDatabaseUrl(raw: string | undefined, appEnv?: string): string | undefined {
  if (raw === undefined || raw.trim() === '') {
    if (appEnv === 'production') {
      throw new Error('DATABASE_URL must be set in production.');
    }
    return undefined;
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('DATABASE_URL must be a valid PostgreSQL connection URL.');
  }
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error('DATABASE_URL must use the postgres:// or postgresql:// scheme.');
  }
  if (appEnv === 'production') assertAuthenticatedDatabaseTls(raw);
  // Validate without rewriting operator-supplied startup options or URL encoding.
  return raw;
}

export const RESIDENT_OTP_SECRET_MIN_LENGTH = 32;
/** Shortest Renflair WhatsApp API key accepted (a sanity floor, not Renflair's format, which is undocumented). */
export const RESIDENT_RENFLAIR_API_KEY_MIN_LENGTH = 16;
const RESIDENT_SMS_PROVIDERS = ['disabled', 'mock', 'renflair-whatsapp'] as const;

/** Resident-portal settings, validated. Nothing here enables resident access on its own: RESIDENT_WEB_ORIGIN must be set. */
export function parseResidentConfig(
  env: NodeJS.ProcessEnv,
  appEnv: string,
  webOrigin: string,
): Pick<
  RuntimeConfig,
  | 'residentWebOrigin'
  | 'residentOtpSecret'
  | 'residentSmsProvider'
  | 'residentRenflairWhatsappApiKey'
> {
  const rawProvider = (env.RESIDENT_SMS_PROVIDER ?? 'disabled').trim().toLowerCase();
  if (!(RESIDENT_SMS_PROVIDERS as readonly string[]).includes(rawProvider)) {
    throw new Error(`RESIDENT_SMS_PROVIDER must be one of: ${RESIDENT_SMS_PROVIDERS.join(', ')}.`);
  }
  if (rawProvider === 'mock' && appEnv === 'production') {
    throw new Error('RESIDENT_SMS_PROVIDER=mock is refused in production.');
  }
  const residentSmsProvider = rawProvider as NonNullable<RuntimeConfig['residentSmsProvider']>;
  // A live provider sends real messages. Production selects it on purpose (provider and key both set). Automated runs never may,
  // and a developer machine may only with an explicit, exact opt-in (the repo's convention for such switches is a variable equal to 1).
  if (residentSmsProvider === 'renflair-whatsapp') {
    if (appEnv === 'test') {
      throw new Error(
        'RESIDENT_SMS_PROVIDER=renflair-whatsapp is refused when APP_ENV=test: automated runs never use a live provider.',
      );
    }
    if (appEnv === 'development' && env.RESIDENT_ALLOW_LIVE_PROVIDER_IN_DEVELOPMENT !== '1') {
      throw new Error(
        'RESIDENT_SMS_PROVIDER=renflair-whatsapp sends real messages: in development it also needs RESIDENT_ALLOW_LIVE_PROVIDER_IN_DEVELOPMENT=1.',
      );
    }
  }
  const rawRenflairWhatsappApiKey = env.RESIDENT_RENFLAIR_WHATSAPP_API_KEY;
  if (
    residentSmsProvider === 'renflair-whatsapp' &&
    (rawRenflairWhatsappApiKey === undefined ||
      rawRenflairWhatsappApiKey.trim().length < RESIDENT_RENFLAIR_API_KEY_MIN_LENGTH)
  ) {
    throw new Error(
      'RESIDENT_RENFLAIR_WHATSAPP_API_KEY must be set (at least 16 characters) when RESIDENT_SMS_PROVIDER=renflair-whatsapp.',
    );
  }
  // The documented request puts the key, the number and the code in a GET query string. Real requests need the owner's recorded
  // acceptance of that exposure (docs/resident-portal/RENFLAIR_OWNER_DECISIONS.md, section 3, Option B); this variable is that
  // acknowledgement. It follows the repository's exact-1 convention and is not read for any other provider.
  if (
    residentSmsProvider === 'renflair-whatsapp' &&
    env.RESIDENT_RENFLAIR_QUERY_STRING_RISK_ACCEPTED !== '1'
  ) {
    throw new Error(
      'RESIDENT_SMS_PROVIDER=renflair-whatsapp sends the API key, number and code in a URL query string: it also needs RESIDENT_RENFLAIR_QUERY_STRING_RISK_ACCEPTED=1, set only after the owner has recorded that decision.',
    );
  }
  const residentRenflairWhatsappApiKey =
    residentSmsProvider === 'renflair-whatsapp' ? rawRenflairWhatsappApiKey?.trim() : undefined;
  const raw = env.RESIDENT_WEB_ORIGIN;
  if (raw === undefined || raw.trim() === '') {
    return {
      residentSmsProvider,
      ...(residentRenflairWhatsappApiKey === undefined ? {} : { residentRenflairWhatsappApiKey }),
    };
  }
  let origin: URL;
  try {
    origin = new URL(raw);
  } catch {
    throw new Error('RESIDENT_WEB_ORIGIN must be an absolute origin URL.');
  }
  if (!['http:', 'https:'].includes(origin.protocol) || origin.origin !== raw.replace(/\/$/, '')) {
    throw new Error('RESIDENT_WEB_ORIGIN must be a valid HTTP(S) origin without a path.');
  }
  if (appEnv === 'production' && origin.protocol !== 'https:') {
    throw new Error('RESIDENT_WEB_ORIGIN must use HTTPS in production.');
  }
  if (origin.origin === webOrigin) {
    throw new Error('RESIDENT_WEB_ORIGIN must differ from WEB_ORIGIN.');
  }
  const secret = env.RESIDENT_OTP_SECRET;
  if (typeof secret !== 'string' || secret.length < RESIDENT_OTP_SECRET_MIN_LENGTH) {
    throw new Error(
      `RESIDENT_OTP_SECRET must be set (at least ${RESIDENT_OTP_SECRET_MIN_LENGTH} characters) when RESIDENT_WEB_ORIGIN is set.`,
    );
  }
  return {
    residentWebOrigin: origin.origin,
    residentOtpSecret: secret,
    residentSmsProvider,
    ...(residentRenflairWhatsappApiKey === undefined ? {} : { residentRenflairWhatsappApiKey }),
  };
}

export function parsePlatformManagement(value: string | undefined): boolean {
  const text = value?.trim();
  if (text === undefined || text === '' || text === 'false') return false;
  if (text === 'true') return true;
  throw new Error('PLATFORM_MANAGEMENT_ENABLED must be true or false.');
}

export function parsePlatformConfig(
  env: NodeJS.ProcessEnv,
  appEnv: string,
  otherOrigins: readonly (string | undefined)[],
): Pick<RuntimeConfig, 'platformWebOrigin' | 'platformMfaKey'> {
  const value = env.PLATFORM_WEB_ORIGIN?.trim();
  if (!value) return {};
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('PLATFORM_WEB_ORIGIN must be an absolute origin URL.');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.origin !== value.replace(/\/$/, '')) {
    throw new Error('PLATFORM_WEB_ORIGIN must be a valid HTTP(S) origin without a path.');
  }
  if (appEnv === 'production' && url.protocol !== 'https:') {
    throw new Error('PLATFORM_WEB_ORIGIN must use HTTPS in production.');
  }
  if (otherOrigins.includes(url.origin)) {
    throw new Error('PLATFORM_WEB_ORIGIN must differ from the owner and resident origins.');
  }
  const key = Buffer.from(env.PLATFORM_MFA_KEY ?? '', 'base64');
  if (key.length !== 32) {
    throw new Error('PLATFORM_MFA_KEY must be 32 random bytes, base64 encoded.');
  }
  return { platformWebOrigin: url.origin, platformMfaKey: key };
}

export function loadRuntimeConfig(env: NodeJS.ProcessEnv = process.env): RuntimeConfig {
  const rawEnv = env.APP_ENV;
  if (rawEnv === undefined) {
    throw new Error('APP_ENV must be explicitly configured.');
  }
  if (!['development', 'test', 'production'].includes(rawEnv)) {
    throw new Error('APP_ENV must be development, test, or production.');
  }
  const webOrigin = env.WEB_ORIGIN ?? 'http://localhost:5173';
  let origin: URL;
  try {
    origin = new URL(webOrigin);
  } catch {
    throw new Error('WEB_ORIGIN must be an absolute origin URL.');
  }
  if (
    !['http:', 'https:'].includes(origin.protocol) ||
    origin.origin !== webOrigin.replace(/\/$/, '')
  ) {
    throw new Error('WEB_ORIGIN must be a valid HTTP(S) origin without a path.');
  }
  if (rawEnv === 'production' && webOrigin.startsWith('http://')) {
    throw new Error('WEB_ORIGIN must use HTTPS in production.');
  }
  const databaseUrl = parseDatabaseUrl(env.DATABASE_URL, rawEnv);
  const sentryDsn = parseSentryDsn(env.SENTRY_DSN);
  return {
    appEnv: rawEnv as RuntimeConfig['appEnv'],
    port: parsePort(env.PORT),
    webOrigin: origin.origin,
    secureCookies: rawEnv === 'production',
    trustProxyHops: parseTrustProxyHops(env.TRUST_PROXY_HOPS, rawEnv),
    logLevel: parseLogLevel(env.LOG_LEVEL, rawEnv),
    ...(sentryDsn === undefined ? {} : { sentryDsn }),
    sentryEnvironment: parseSentryEnvironment(env.SENTRY_ENVIRONMENT, rawEnv),
    ...(databaseUrl === undefined ? {} : { databaseUrl }),
    ...parseResidentConfig(env, rawEnv, origin.origin),
    platformManagementEnabled: parsePlatformManagement(env.PLATFORM_MANAGEMENT_ENABLED),
    ...parsePlatformConfig(env, rawEnv, [
      origin.origin,
      env.RESIDENT_WEB_ORIGIN?.trim().replace(/\/$/, ''),
    ]),
  };
}
