import {
  HttpException,
  HttpStatus,
  Injectable,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';

export const HOSTEL_LOOKUP_LIMIT = 60;
const WINDOW_MS = 60_000;

/**
 * A small per-address limit for the public hostel-name lookup. In memory on purpose: it protects one cheap read of a
 * non-secret value, so it needs neither a table nor to survive a restart.
 */
@Injectable()
export class HostelLookupLimitGuard implements CanActivate {
  private readonly hits = new Map<string, { count: number; resetAt: number }>();

  canActivate(context: ExecutionContext): boolean {
    const ip = context.switchToHttp().getRequest<{ ip?: string }>().ip ?? 'unknown';
    const now = Date.now();
    if (this.hits.size > 10_000) this.hits.clear(); // bounded memory
    const entry = this.hits.get(ip);
    if (!entry || now >= entry.resetAt) {
      this.hits.set(ip, { count: 1, resetAt: now + WINDOW_MS });
      return true;
    }
    entry.count += 1;
    if (entry.count > HOSTEL_LOOKUP_LIMIT)
      throw new HttpException({ code: 'RATE_LIMITED' }, HttpStatus.TOO_MANY_REQUESTS);
    return true;
  }
}
