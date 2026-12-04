import type { INestApplication } from '@nestjs/common';
import helmet from 'helmet';
import type { RuntimeConfig } from './config.js';
import { AllExceptionsFilter } from './observability/all-exceptions.filter.js';
import { httpLoggingMiddleware } from './observability/http-logging.js';
import { log } from './observability/json-logger.js';
import { REQUEST_ID_HEADER, requestIdMiddleware } from './observability/request-id.js';

export const API_PREFIX = 'api/v1';

/** Request headers the browser client may send cross-origin. Everything else is refused at the preflight. */
export const CORS_ALLOWED_HEADERS = ['Content-Type', 'X-CSRF-Token', 'Idempotency-Key'];
export const CORS_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'];

/** Paths the resident portal origin may call (under the API prefix). Everything else is owner-only. */
export const RESIDENT_ORIGIN_PATHS = [`/${API_PREFIX}/resident-auth`, `/${API_PREFIX}/me`] as const;

/** True for a request path under a resident-portal route (`/me/*` or `/resident-auth/*`); query strings are ignored. */
export function isResidentPath(path: string): boolean {
  const clean = path.split('?')[0] ?? '';
  return RESIDENT_ORIGIN_PATHS.some((prefix) => clean === prefix || clean.startsWith(`${prefix}/`));
}

/**
 * Resident responses are never cacheable, whatever their status. The controllers already set this on their own answers; this
 * covers the answers they never get to give: the global access guard refuses an unauthenticated or wrong-principal call (401, 403)
 * before any controller runs, and an unknown path under a resident prefix is a 404. Scoped to the resident paths only, so owner
 * routes keep their existing cache behaviour.
 */
export function residentNoStoreMiddleware(
  request: { originalUrl?: string; url?: string },
  response: { setHeader: (name: string, value: string) => void },
  next: () => void,
): void {
  if (isResidentPath(request.originalUrl ?? request.url ?? '')) {
    response.setHeader('Cache-Control', 'no-store');
  }
  next();
}

export function isOriginAllowed(
  config: Pick<RuntimeConfig, 'webOrigin' | 'residentWebOrigin' | 'platformWebOrigin'>,
  origin: string | undefined,
  path: string,
): boolean {
  if (typeof origin !== 'string') return false;
  // The Superadmin origin may call only platform routes, and no other origin may call them.
  const platform = /^\/api\/v1\/platform(?=\/|\?|$)/i.test(path);
  if (platform) return origin === config.platformWebOrigin;
  if (origin === config.webOrigin) return true;
  if (config.residentWebOrigin && origin === config.residentWebOrigin) {
    return isResidentPath(path);
  }
  return false;
}

/**
 * The HTTP-level configuration shared by the real server (main.ts) and the integration tests, so the tests
 * exercise exactly what production runs: proxy trust, security headers, credentialed CORS for one exact
 * origin, the API prefix and graceful shutdown.
 *
 * Browser model (API on its own host, web on another host of the same registrable domain):
 *  - the session and CSRF cookies are host-only on the API host (no `Domain`), HttpOnly, SameSite=Strict;
 *  - the web app gets the CSRF token from the body of GET /auth/csrf, keeps it in memory, and sends it in the
 *    X-CSRF-Token header with `credentials: 'include'`; the server compares it with the cookie;
 *  - CORS allows exactly WEB_ORIGIN with credentials, never `*`.
 */
export function configureApp(app: INestApplication, config: RuntimeConfig): void {
  // Logging first: structured JSON on stdout for Railway, one request id per request, one access-log line per request,
  // and a single exception filter so no error response ever carries internals.
  log.configure({
    level: config.logLevel,
    base: {
      env: config.appEnv,
      ...(process.env.RAILWAY_GIT_COMMIT_SHA
        ? { version: process.env.RAILWAY_GIT_COMMIT_SHA }
        : {}),
    },
  });
  app.useLogger(log);
  app.use(requestIdMiddleware);
  app.use(httpLoggingMiddleware);
  app.use(residentNoStoreMiddleware);
  app.useGlobalFilters(new AllExceptionsFilter());
  if (config.trustProxyHops > 0) {
    // The express instance is reached through the platform adapter.
    (app.getHttpAdapter().getInstance() as { set: (k: string, v: unknown) => void }).set(
      'trust proxy',
      config.trustProxyHops,
    );
  }
  app.use(helmet());
  // Exact origins, each compared as a whole string, never a wildcard. The owner app's origin may call everything; the resident
  // portal's origin may call ONLY the resident routes, so a script on the resident site can never read an owner endpoint even if an
  // owner is signed in in the same browser. Anyone else gets no CORS headers at all (not even the allowed origin echoed back), and
  // the response varies by Origin so caches never mix the two.
  app.enableCors(
    (
      request: { headers: { origin?: string }; originalUrl?: string; url?: string },
      callback: (error: Error | null, options?: Record<string, unknown>) => void,
    ) => {
      const origin = request.headers.origin;
      callback(null, {
        origin: isOriginAllowed(config, origin, request.originalUrl ?? request.url ?? '')
          ? origin
          : false,
        credentials: true,
        methods: CORS_METHODS,
        allowedHeaders: CORS_ALLOWED_HEADERS,
        // the browser app may read the id of a failed call, to quote it when asking for help
        exposedHeaders: [REQUEST_ID_HEADER],
        maxAge: 600,
      });
    },
  );
  app.setGlobalPrefix(API_PREFIX);
  app.enableShutdownHooks();
}
