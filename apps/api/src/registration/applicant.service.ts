import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service.js';
import { acceptsNewBusiness } from '../common/hostel-state.js';
import type { Prisma } from '../generated/client.js';
import { log } from '../observability/json-logger.js';
import {
  generateOtp,
  hashOtp,
  otpMatches,
  otpMessageBody,
  requireOtpSecret,
} from '../resident-auth/otp.js';
import { normalizeIndianMobile } from '../resident-auth/phone.js';
import {
  GENERIC_CODE_FAILURE,
  OTP_MAX_ATTEMPTS,
  OTP_RESEND_COOLDOWN_SECONDS,
  OTP_TTL_MS,
  PORTAL_ELIGIBLE,
} from '../resident-auth/policy.js';
import { ResidentSessionService } from '../resident-auth/resident-session.service.js';
import { ResidentThrottleService } from '../resident-auth/resident-throttle.service.js';
import { SmsDispatcher } from '../resident-auth/sms/sms.js';
import {
  assertComplete,
  OPEN_FOR_APPLICANT,
  parseDetails,
  type Details,
} from './registration.rules.js';

export const REGISTRATION_SESSION_MS = 60 * 60 * 1000;

const hashToken = (token: string) =>
  createHash('sha256').update(`registration-session:${token}`, 'utf8').digest('hex');

export interface Applicant {
  organizationId: string;
  phone: string;
}

export type VerifyOutcome =
  | { state: 'SIGNED_IN'; residentSecret: string }
  | { state: 'APPLICATION'; registrationToken: string }
  | { state: 'INACTIVE' | 'OTHER_HOSTEL' | 'CLOSED' };

/** Every resident record of this hostel whose stored number is the same mobile, however it was typed. */
export async function residentsWithPhone(
  db: Pick<Prisma.TransactionClient, 'resident'>,
  organizationId: string,
  phone: string,
) {
  const candidates = await db.resident.findMany({
    where: { organizationId, phone: { not: null } },
    select: { id: true, phone: true, status: true },
  });
  return candidates.filter((r) => normalizeIndianMobile(r.phone) === phone);
}

/**
 * The applicant's side. A phone number proven here can see and edit its own application and nothing else: the session is
 * separate from resident sessions and grants no resident data.
 */
@Injectable()
export class ApplicantService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ResidentThrottleService) private readonly throttle: ResidentThrottleService,
    @Inject(ResidentSessionService) private readonly sessions: ResidentSessionService,
    @Inject(SmsDispatcher) private readonly sms: SmsDispatcher,
  ) {}

  private async hostel(publicId: unknown) {
    const found =
      typeof publicId === 'string' && /^[0-9a-f]{12}$/.test(publicId)
        ? await this.prisma.db.organization.findFirst({
            where: { publicId, status: 'ACTIVE' },
            select: {
              id: true,
              name: true,
              registrationSettings: true,
              suspendedAt: true,
              pendingActivation: true,
            },
          })
        : null;
    if (!found) throw new NotFoundException({ code: 'HOSTEL_NOT_FOUND' });
    return found;
  }

  private rateLimited(until: Date | null): HttpException {
    const retryAfterSeconds = until
      ? Math.max(1, Math.ceil((until.getTime() - Date.now()) / 1000))
      : 60;
    return new HttpException(
      { code: 'OTP_RATE_LIMITED', retryAfterSeconds },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  /** Counts the request against the address, the number's cooldown and the number's hourly allowance. */
  private async limit(phone: string, ip: string): Promise<void> {
    const address = { scope: 'OTP_REQUEST_ADDRESS' as const, value: ip };
    const number = { scope: 'OTP_REQUEST_PHONE' as const, value: phone };
    const cooldown = { scope: 'OTP_COOLDOWN_PHONE' as const, value: phone };
    const locked = await this.throttle.lockedUntil([address, number]);
    if (locked) throw this.rateLimited(locked);
    if (!(await this.throttle.hit(address)))
      throw this.rateLimited(await this.throttle.lockedUntil([address]));
    if (!(await this.throttle.tryLock(cooldown, OTP_RESEND_COOLDOWN_SECONDS)))
      throw this.rateLimited(await this.throttle.lockedUntil([cooldown]));
    if (!(await this.throttle.hit(number)))
      throw this.rateLimited(await this.throttle.lockedUntil([number]));
  }

  async requestCode(publicId: unknown, rawPhone: unknown, ip: string) {
    const phone = normalizeIndianMobile(rawPhone);
    if (!phone) throw new BadRequestException({ code: 'INVALID_PHONE_NUMBER' });
    const hostel = await this.hostel(publicId);
    await this.limit(phone, ip);
    const answer = { requested: true as const, resendAfterSeconds: OTP_RESEND_COOLDOWN_SECONDS };

    const [application, account, records] = await Promise.all([
      this.prisma.db.registrationApplication.count({
        where: { organizationId: hostel.id, phoneE164: phone },
      }),
      this.prisma.db.residentAccount.count({ where: { phoneE164: phone, ...PORTAL_ELIGIBLE } }),
      residentsWithPhone(this.prisma.db, hostel.id, phone),
    ]);
    const known = application > 0 || account > 0 || records.length > 0;
    if (!known) {
      if (!hostel.registrationSettings?.enabled || !acceptsNewBusiness(hostel)) return answer;
      // A daily ceiling per hostel on messages to numbers it has never seen: the limit that protects the message budget.
      const admitted = await this.throttle.hit(
        { scope: 'REG_DAILY_HOSTEL', value: hostel.id },
        {
          limit: hostel.registrationSettings.dailyCodeLimit,
          windowSeconds: 86400,
          lockSeconds: 86400,
        },
      );
      if (!admitted)
        throw new HttpException({ code: 'REGISTRATION_BUSY' }, HttpStatus.TOO_MANY_REQUESTS);
    }

    const id = randomUUID();
    const code = generateOtp();
    const expiresAt = new Date(Date.now() + OTP_TTL_MS);
    await this.prisma.db.$transaction(async (tx) => {
      await tx.registrationCode.updateMany({
        where: { organizationId: hostel.id, phoneE164: phone, consumedAt: null },
        data: { consumedAt: new Date() },
      });
      await tx.registrationCode.create({
        data: {
          id,
          organizationId: hostel.id,
          phoneE164: phone,
          codeHash: hashOtp(requireOtpSecret(), id, hostel.id, code),
          expiresAt,
        },
      });
    });
    const delivery = await this.sms.send({
      to: phone,
      body: otpMessageBody(code, OTP_TTL_MS / 60000),
      reference: id,
      expiresAt,
    });
    if (delivery.status !== 'SENT') {
      await this.prisma.db.registrationCode.updateMany({
        where: { id },
        data: { consumedAt: new Date() },
      });
      log.warn('registration code delivery failed', {
        context: 'registration',
        challengeId: id,
        failureCode: delivery.failure?.code,
      });
    }
    return answer;
  }

  async verifyCode(
    publicId: unknown,
    rawPhone: unknown,
    rawCode: unknown,
    ip: string,
  ): Promise<VerifyOutcome> {
    const phone = normalizeIndianMobile(rawPhone);
    const code = typeof rawCode === 'string' && /^\d{6}$/.test(rawCode) ? rawCode : null;
    const hostel = await this.hostel(publicId);
    const targets = [
      ...(phone ? [{ scope: 'OTP_VERIFY_PHONE' as const, value: phone }] : []),
      { scope: 'OTP_VERIFY_ADDRESS' as const, value: ip },
    ];
    const locked = await this.throttle.lockedUntil(targets);
    if (locked) throw this.rateLimited(locked);
    const refuse = async () => {
      for (const target of targets) await this.throttle.hit(target);
      return new UnauthorizedException({ code: GENERIC_CODE_FAILURE });
    };
    if (!phone || !code) throw await refuse();

    const challenge = await this.prisma.db.registrationCode.findFirst({
      where: { organizationId: hostel.id, phoneE164: phone, consumedAt: null },
      orderBy: { createdAt: 'desc' },
    });
    if (!challenge) throw await refuse();
    // Counted before comparing, so parallel guesses cannot exceed the limit.
    const counted = await this.prisma.db.registrationCode.updateMany({
      where: {
        id: challenge.id,
        consumedAt: null,
        expiresAt: { gt: new Date() },
        attempts: { lt: OTP_MAX_ATTEMPTS },
      },
      data: { attempts: { increment: 1 } },
    });
    if (counted.count !== 1) throw await refuse();
    if (!otpMatches(challenge.codeHash, requireOtpSecret(), challenge.id, hostel.id, code))
      throw await refuse();
    const consumed = await this.prisma.db.registrationCode.updateMany({
      where: { id: challenge.id, consumedAt: null },
      data: { consumedAt: new Date() },
    });
    if (consumed.count !== 1) throw await refuse();
    await this.throttle.reset({ scope: 'OTP_VERIFY_PHONE', value: phone });
    return this.outcome(hostel, phone);
  }

  /** What a proven number gets. Only reached after the code was verified, so it may speak about that number. */
  private async outcome(
    hostel: Awaited<ReturnType<ApplicantService['hostel']>>,
    phone: string,
  ): Promise<VerifyOutcome> {
    const db = this.prisma.db;
    const account = await db.residentAccount.findFirst({
      where: { phoneE164: phone, status: { not: 'REVOKED' } },
      select: { id: true, organizationId: true },
    });
    if (account) {
      if (account.organizationId !== hostel.id) return { state: 'OTHER_HOSTEL' };
      const session = await db.$transaction(async (tx) => {
        const eligible = await tx.residentAccount.count({
          where: { id: account.id, ...PORTAL_ELIGIBLE },
        });
        return eligible === 1 ? this.sessions.createIn(tx, account.id, hostel.id) : null;
      });
      return session
        ? { state: 'SIGNED_IN', residentSecret: session.secret }
        : { state: 'INACTIVE' };
    }

    const key = { organizationId_phoneE164: { organizationId: hostel.id, phoneE164: phone } };
    let application = await db.registrationApplication.findUnique({ where: key });
    if (!application) {
      const records = await residentsWithPhone(db, hostel.id, phone);
      const active = records.find((r) => r.status === 'ACTIVE');
      if (records.length && !active) return { state: 'INACTIVE' };
      // Suspended or not yet activated: no new registration record, not even for someone already in the books.
      if (!acceptsNewBusiness(hostel) || (!active && !hostel.registrationSettings?.enabled))
        return { state: 'CLOSED' };
      application = await db.registrationApplication.upsert({
        where: key,
        update: {},
        // Already in the hostel's records: nothing to fill in, management only has to give access.
        create: {
          organizationId: hostel.id,
          phoneE164: phone,
          ...(active
            ? { existingResidentId: active.id, status: 'SUBMITTED', submittedAt: new Date() }
            : {}),
        },
      });
    }
    const token = randomBytes(32).toString('base64url');
    await db.registrationSession.create({
      data: {
        tokenHash: hashToken(token),
        organizationId: hostel.id,
        phoneE164: phone,
        expiresAt: new Date(Date.now() + REGISTRATION_SESSION_MS),
      },
    });
    return { state: 'APPLICATION', registrationToken: token };
  }

  async authenticate(token: string): Promise<Applicant> {
    const session = token
      ? await this.prisma.db.registrationSession.findUnique({
          where: { tokenHash: hashToken(token) },
          include: { organization: { select: { status: true } } },
        })
      : null;
    if (
      !session ||
      session.revokedAt ||
      session.expiresAt.getTime() <= Date.now() ||
      session.organization.status !== 'ACTIVE'
    )
      throw new UnauthorizedException({ code: 'UNAUTHENTICATED' });
    return { organizationId: session.organizationId, phone: session.phoneE164 };
  }

  async end(token: string): Promise<void> {
    if (!token) return;
    await this.prisma.db.registrationSession.updateMany({
      where: { tokenHash: hashToken(token), revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  private async own(applicant: Applicant) {
    const row = await this.prisma.db.registrationApplication.findUnique({
      where: {
        organizationId_phoneE164: {
          organizationId: applicant.organizationId,
          phoneE164: applicant.phone,
        },
      },
      include: { organization: { select: { name: true } } },
    });
    if (!row) throw new NotFoundException({ code: 'NO_APPLICATION' });
    return row;
  }

  async view(applicant: Applicant) {
    const row = await this.own(applicant);
    return {
      hostelName: row.organization.name,
      phone: row.phoneE164,
      status: row.status,
      inRecords: row.existingResidentId !== null,
      details: row.details as Details,
      note: ['CORRECTION_REQUIRED', 'REJECTED'].includes(row.status) ? row.reviewNote : null,
      version: row.version,
    };
  }

  private async write(
    applicant: Applicant,
    version: unknown,
    change: (current: Details) => Prisma.RegistrationApplicationUpdateManyMutationInput,
  ) {
    const hostel = await this.prisma.db.organization.findUniqueOrThrow({
      where: { id: applicant.organizationId },
      select: { suspendedAt: true, pendingActivation: true },
    });
    if (!acceptsNewBusiness(hostel))
      throw new ForbiddenException({ code: 'HOSTEL_REGISTRATION_PAUSED' });
    const row = await this.own(applicant);
    if (!(OPEN_FOR_APPLICANT as readonly string[]).includes(row.status))
      throw new ConflictException({ code: 'NOT_EDITABLE' });
    const data = change(row.details as Details);
    const updated = await this.prisma.db.registrationApplication.updateMany({
      where: { id: row.id, version: Number(version) || 0, status: { in: [...OPEN_FOR_APPLICANT] } },
      data: { ...data, version: { increment: 1 } },
    });
    if (updated.count !== 1) throw new ConflictException({ code: 'STALE_VERSION' });
    return this.view(applicant);
  }

  save(applicant: Applicant, details: unknown, version: unknown) {
    const changes = parseDetails(details);
    return this.write(applicant, version, (current) => ({
      details: { ...current, ...changes },
    }));
  }

  submit(applicant: Applicant, version: unknown) {
    return this.write(applicant, version, (current) => {
      assertComplete(current);
      return { status: 'SUBMITTED', submittedAt: new Date(), reviewNote: null };
    });
  }
}
