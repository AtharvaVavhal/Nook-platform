import { randomUUID, createHash } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import type { Prisma } from '../generated/client.js';
import { log } from '../observability/json-logger.js';
import { auditRequestId } from '../observability/request-context.js';
import type { ResidentAuthContext } from '../resident-auth/resident-auth.types.js';
import { nextOnboarding, parseOnboardingCommand } from './onboarding.rules.js';
import { processPhoto } from './photo.processor.js';
import { PHOTO_STORAGE, photoKeys, storageCall, type PhotoStorage } from './photo.storage.js';
import {
  DEFAULT_COUNTRY,
  completionIssues,
  isMinor,
  photoStatus,
  parseContactsInput,
  parseDetailsInput,
} from './profile.rules.js';

export const PHOTO_UPLOADS_PER_HOUR = 10;
export const CORRECTION_LIMIT = 5;

type Db = Prisma.TransactionClient;
const notFound = () => new NotFoundException();

const PHOTO_ACTIONS = ['resident_profile.photo_uploaded', 'resident_profile.photo_replaced'];

export type PhotoPolicy = 'OFF' | 'OPTIONAL' | 'REQUIRED';

/** Resident-side profile: information, contacts, guardian acknowledgement, correction requests and the photograph. */
@Injectable()
export class ResidentProfileService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PHOTO_STORAGE) private readonly storage: PhotoStorage | null,
  ) {}

  /** The configured policy, or OFF when no storage is configured: a photograph can never be required if it cannot be kept. */
  effectivePolicy(stored: string): PhotoPolicy {
    if (!this.storage) return 'OFF';
    return stored === 'REQUIRED' || stored === 'OFF' ? stored : 'OPTIONAL';
  }

  private audit(
    tx: Db,
    ctx: ResidentAuthContext,
    action: string,
    metadata: Prisma.InputJsonObject = {},
  ) {
    // Never a phone number, an address, an image URL or an object key.
    return tx.auditEvent.create({
      data: {
        organizationId: ctx.organizationId,
        actorUserId: null,
        action,
        targetType: 'resident',
        targetId: ctx.residentId,
        requestId: auditRequestId(),
        reasonCode: null,
        metadata: { accountId: ctx.accountId, ...metadata },
      },
    });
  }

  /** Locks the resident, checks the account is active and returns what the rules need. Same gate as the rest of onboarding. */
  private async open(tx: Db, ctx: ResidentAuthContext) {
    if (ctx.serviceRestricted) throw new ForbiddenException({ code: 'HOSTEL_SERVICE_RESTRICTED' });
    await tx.$queryRaw`SELECT id FROM residents WHERE id = ${ctx.residentId}::uuid AND organization_id = ${ctx.organizationId}::uuid FOR UPDATE`;
    const account = await tx.residentAccount.findFirst({
      where: {
        id: ctx.accountId,
        residentId: ctx.residentId,
        organizationId: ctx.organizationId,
        status: 'ACTIVE',
        resident: { status: 'ACTIVE' },
      },
      select: {
        phoneE164: true,
        resident: {
          select: {
            phone: true,
            dateOfBirth: true,
            emergencyContactName: true,
            emergencyContactPhone: true,
            emergencyContactRelation: true,
            organization: { select: { residentPhotoPolicy: true } },
          },
        },
      },
    });
    if (!account) throw notFound();
    return account;
  }

  private scope(ctx: ResidentAuthContext) {
    return { residentId: ctx.residentId, organizationId: ctx.organizationId };
  }

  private onboardingWhere(ctx: ResidentAuthContext) {
    return {
      residentId_organizationId: { residentId: ctx.residentId, organizationId: ctx.organizationId },
    };
  }

  /** Moves the onboarding row with the standard state machine. A row must exist: the welcome screen creates it. */
  private async progress(
    tx: Db,
    ctx: ResidentAuthContext,
    action: 'details-submitted' | 'contacts-submitted',
    version: unknown,
  ) {
    const command = parseOnboardingCommand({ action, version });
    const current = await tx.residentOnboarding.findUnique({ where: this.onboardingWhere(ctx) });
    if (!current) throw new ConflictException({ code: 'ONBOARDING_CHANGED' });
    const next = nextOnboarding(current, command);
    if (next === current) return current;
    return tx.residentOnboarding.update({ where: this.onboardingWhere(ctx), data: next });
  }

  async saveDetails(ctx: ResidentAuthContext, body: unknown) {
    const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    const details = parseDetailsInput(b.details);
    return this.prisma.db.$transaction(async (tx) => {
      await this.open(tx, ctx);
      const existing = await tx.residentProfile.findUnique({ where: this.onboardingWhere(ctx) });
      if (existing?.detailsVerifiedAt) throw new ConflictException({ code: 'SECTION_VERIFIED' });
      await this.progress(tx, ctx, 'details-submitted', b.version);
      const now = new Date();
      const data = { ...details, detailsSubmittedAt: now };
      await tx.residentProfile.upsert({
        where: this.onboardingWhere(ctx),
        create: { ...data, residentId: ctx.residentId, organizationId: ctx.organizationId },
        update: data,
      });
      await this.audit(tx, ctx, 'resident_profile.details_submitted', {
        occupation: details.occupation,
      });
      return { saved: true };
    });
  }

  async saveContacts(ctx: ResidentAuthContext, body: unknown) {
    const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    return this.prisma.db.$transaction(async (tx) => {
      const account = await this.open(tx, ctx);
      const person = account.resident;
      const existing = await tx.residentProfile.findUnique({ where: this.onboardingWhere(ctx) });
      if (existing?.contactsVerifiedAt) throw new ConflictException({ code: 'SECTION_VERIFIED' });
      const contacts = parseContactsInput(b.contacts, {
        residentPhone: account.phoneE164,
        residentRecordPhone: person.phone,
        dateOfBirth: person.dateOfBirth,
        onFile: {
          name: person.emergencyContactName,
          phone: person.emergencyContactPhone,
          relation: person.emergencyContactRelation,
        },
        today: new Date(),
      });
      await this.progress(tx, ctx, 'contacts-submitted', b.version);
      const data = {
        guardianName: contacts.guardian?.name ?? null,
        guardianRelation: contacts.guardian?.relation ?? null,
        guardianPhone: contacts.guardian?.phone ?? null,
        emergencyName: contacts.emergency?.name ?? null,
        emergencyRelation: contacts.emergency?.relation ?? null,
        emergencyPhone: contacts.emergency?.phone ?? null,
        emergencySameAsGuardian: contacts.sameAsGuardian,
        extraEmergencyName: contacts.extra?.name ?? null,
        extraEmergencyRelation: contacts.extra?.relation ?? null,
        extraEmergencyPhone: contacts.extra?.phone ?? null,
        contactsSubmittedAt: new Date(),
        // A changed guardian is a new person to acknowledge.
        guardianAcknowledgedAt: null,
      };
      await tx.residentProfile.upsert({
        where: this.onboardingWhere(ctx),
        create: { ...data, residentId: ctx.residentId, organizationId: ctx.organizationId },
        update: data,
      });
      await this.audit(tx, ctx, 'resident_profile.contacts_submitted', {
        hasGuardian: Boolean(contacts.guardian),
        hasExtra: Boolean(contacts.extra),
      });
      return { saved: true };
    });
  }

  /** Minors only: the final-screen acknowledgement that the guardian has seen the rules and privacy notice. */
  async acknowledgeAsGuardian(ctx: ResidentAuthContext) {
    return this.prisma.db.$transaction(async (tx) => {
      const account = await this.open(tx, ctx);
      if (!isMinor(account.resident.dateOfBirth, new Date()))
        throw new ConflictException({ code: 'NOT_A_MINOR' });
      const profile = await tx.residentProfile.findUnique({ where: this.onboardingWhere(ctx) });
      if (!profile?.contactsSubmittedAt || !profile.guardianPhone)
        throw new ConflictException({ code: 'GUARDIAN_REQUIRED_FOR_MINOR' });
      await tx.residentProfile.update({
        where: this.onboardingWhere(ctx),
        data: { guardianAcknowledgedAt: new Date() },
      });
      await this.audit(tx, ctx, 'resident_profile.guardian_acknowledged');
      return { acknowledged: true };
    });
  }

  /** What `complete` needs on top of the state machine. Called inside the completion transaction. */
  async completionBlockers(tx: Db, ctx: ResidentAuthContext, storageReachable = true) {
    const account = await this.open(tx, ctx);
    const [profile, photo] = await Promise.all([
      tx.residentProfile.findUnique({ where: this.onboardingWhere(ctx) }),
      tx.residentPhoto.findFirst({ where: { ...this.scope(ctx), removedAt: null } }),
    ]);
    return completionIssues({
      detailsSubmitted: Boolean(profile?.detailsSubmittedAt),
      contactsSubmitted: Boolean(profile?.contactsSubmittedAt),
      minor: isMinor(account.resident.dateOfBirth, new Date()),
      guardianAcknowledged: Boolean(profile?.guardianAcknowledgedAt),
      photoPolicy: this.effectivePolicy(account.resident.organization.residentPhotoPolicy),
      hasPhoto: Boolean(photo),
      guardianConsentRecorded: Boolean(profile?.guardianConsentRecordedAt),
      storageReachable,
    });
  }

  /** One cheap read of a key that never exists, with a short timeout. Used only to avoid trapping a resident when storage is down. */
  async storageReachable(): Promise<boolean> {
    const storage = this.storage;
    if (!storage) return true; // policy is already OFF
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        storage.get('health/probe'),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('timeout')), 4000);
        }),
      ]);
      return true;
    } catch {
      log.error('resident photo storage probe failed', { context: 'resident-photo' });
      return false;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async requestCorrection(ctx: ResidentAuthContext, body: unknown) {
    const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    const section = b.section;
    const message = typeof b.message === 'string' ? b.message.trim() : '';
    if (
      (section !== 'DETAILS' && section !== 'CONTACTS' && section !== 'PHOTO') ||
      message.length < 3 ||
      message.length > 1000 ||
      Object.keys(b).some((k) => !['section', 'message'].includes(k))
    )
      throw new BadRequestException({ code: 'INVALID_CORRECTION' });
    return this.prisma.db.$transaction(async (tx) => {
      await this.open(tx, ctx);
      const open = await tx.residentProfileCorrection.count({
        where: { organizationId: ctx.organizationId, residentId: ctx.residentId, resolvedAt: null },
      });
      if (open >= CORRECTION_LIMIT)
        throw new ConflictException({ code: 'TOO_MANY_OPEN_CORRECTIONS' });
      await tx.residentProfileCorrection.create({
        data: { organizationId: ctx.organizationId, residentId: ctx.residentId, section, message },
      });
      await this.audit(tx, ctx, 'resident_profile.correction_requested', { section });
      return { requested: true };
    });
  }

  /** Everything the two new screens need, for the signed-in resident only. */
  async snapshot(ctx: ResidentAuthContext) {
    const [account, profile, photo, corrections] = await Promise.all([
      this.prisma.db.residentAccount.findFirst({
        where: {
          id: ctx.accountId,
          residentId: ctx.residentId,
          organizationId: ctx.organizationId,
        },
        select: {
          resident: {
            select: {
              dateOfBirth: true,
              emergencyContactName: true,
              emergencyContactPhone: true,
              emergencyContactRelation: true,
              organization: { select: { residentPhotoPolicy: true } },
            },
          },
        },
      }),
      this.prisma.db.residentProfile.findUnique({ where: this.onboardingWhere(ctx) }),
      this.prisma.db.residentPhoto.findFirst({
        where: { ...this.scope(ctx), removedAt: null },
        select: { uploadedAt: true },
      }),
      this.prisma.db.residentProfileCorrection.findMany({
        where: { organizationId: ctx.organizationId, residentId: ctx.residentId, resolvedAt: null },
        orderBy: { createdAt: 'asc' },
        select: { section: true, createdAt: true },
      }),
    ]);
    if (!account) throw notFound();
    const person = account.resident;
    const held = person.emergencyContactPhone
      ? {
          name: person.emergencyContactName,
          relation: person.emergencyContactRelation,
          phone: person.emergencyContactPhone,
        }
      : null;
    const contact = (name?: string | null, relation?: string | null, phone?: string | null) =>
      name || phone ? { name: name ?? '', relation: relation ?? '', phone: phone ?? '' } : null;
    return {
      minor: isMinor(person.dateOfBirth, new Date()),
      details: profile?.detailsSubmittedAt
        ? {
            addressLine1: profile.addressLine1,
            addressLine2: profile.addressLine2,
            city: profile.city,
            district: profile.district,
            state: profile.state,
            pinCode: profile.pinCode,
            country: profile.country ?? DEFAULT_COUNTRY,
            occupation: profile.occupation,
            institution: profile.institution,
            course: profile.course,
            academicYear: profile.academicYear,
            employer: profile.employer,
            designation: profile.designation,
          }
        : null,
      detailsVerified: Boolean(profile?.detailsVerifiedAt),
      contacts: profile?.contactsSubmittedAt
        ? {
            guardian: contact(
              profile.guardianName,
              profile.guardianRelation,
              profile.guardianPhone,
            ),
            emergency: contact(
              profile.emergencyName,
              profile.emergencyRelation,
              profile.emergencyPhone,
            ),
            sameAsGuardian: profile.emergencySameAsGuardian,
            extra: contact(
              profile.extraEmergencyName,
              profile.extraEmergencyRelation,
              profile.extraEmergencyPhone,
            ),
          }
        : null,
      // The contact management already holds: shown to the resident, who may add a missing relationship but not change it.
      contactOnFile: held,
      contactsVerified: Boolean(profile?.contactsVerifiedAt),
      guardianAcknowledged: Boolean(profile?.guardianAcknowledgedAt),
      photo: {
        policy: this.effectivePolicy(person.organization.residentPhotoPolicy),
        present: Boolean(photo),
        updatedAt: photo?.uploadedAt.toISOString() ?? null,
        // For a minor, management must record the guardian's consent before a photograph can be added.
        guardianConsentRecorded: Boolean(profile?.guardianConsentRecordedAt),
      },
      openCorrections: corrections.map((c) => ({
        section: c.section,
        requestedAt: c.createdAt.toISOString(),
      })),
    };
  }

  // ---- photograph ----

  /**
   * Light read for My Profile and the dashboard, available at any time after sign-in (it does not depend on onboarding being
   * unfinished). It never touches storage, so a storage outage cannot hide it. `status` is what the dashboard acts on;
   * `replaceLocked` is true when management has verified the details, so the resident must ask for a correction to replace.
   */
  async photoStatus(ctx: ResidentAuthContext) {
    const [account, profile, photo, openCorrection] = await Promise.all([
      this.prisma.db.residentAccount.findFirst({
        where: {
          id: ctx.accountId,
          residentId: ctx.residentId,
          organizationId: ctx.organizationId,
          status: 'ACTIVE',
          resident: { status: 'ACTIVE' },
        },
        select: {
          resident: {
            select: { dateOfBirth: true, organization: { select: { residentPhotoPolicy: true } } },
          },
        },
      }),
      this.prisma.db.residentProfile.findUnique({ where: this.onboardingWhere(ctx) }),
      this.prisma.db.residentPhoto.findFirst({
        where: { ...this.scope(ctx), removedAt: null },
        select: { uploadedAt: true },
      }),
      this.prisma.db.residentProfileCorrection.count({
        where: {
          organizationId: ctx.organizationId,
          residentId: ctx.residentId,
          section: 'PHOTO',
          resolvedAt: null,
        },
      }),
    ]);
    if (!account) throw notFound();
    const policy = this.effectivePolicy(account.resident.organization.residentPhotoPolicy);
    const minor = isMinor(account.resident.dateOfBirth, new Date());
    const consent = Boolean(profile?.guardianConsentRecordedAt);
    return {
      policy,
      status: photoStatus({
        policy,
        hasPhoto: Boolean(photo),
        minor,
        guardianConsentRecorded: consent,
      }),
      present: Boolean(photo),
      updatedAt: photo?.uploadedAt.toISOString() ?? null,
      minor,
      guardianConsentRecorded: consent,
      replaceLocked: Boolean(photo) && Boolean(profile?.detailsVerifiedAt) && openCorrection === 0,
    };
  }

  private requireStorage(): PhotoStorage {
    if (!this.storage) throw new HttpException({ code: 'PHOTO_STORAGE_UNAVAILABLE' }, 503);
    return this.storage;
  }

  /** Serialises with resident-side writes. Staff changes that affect what a resident may do take the same lock. */
  async lockResident(tx: Db, organizationId: string, residentId: string) {
    await tx.$queryRaw`SELECT id FROM residents WHERE id = ${residentId}::uuid AND organization_id = ${organizationId}::uuid FOR UPDATE`;
  }

  async uploadPhoto(ctx: ResidentAuthContext, bytes: Buffer) {
    const storage = this.requireStorage();
    // Refuse a minor without recorded guardian consent before anything is processed or stored. Re-checked under lock below.
    const pre = await this.prisma.db.residentAccount.findFirst({
      where: { id: ctx.accountId, residentId: ctx.residentId, organizationId: ctx.organizationId },
      select: {
        resident: {
          select: {
            dateOfBirth: true,
            profile: { select: { guardianConsentRecordedAt: true } },
          },
        },
      },
    });
    if (
      pre &&
      isMinor(pre.resident.dateOfBirth, new Date()) &&
      !pre.resident.profile?.guardianConsentRecordedAt
    )
      throw new ConflictException({ code: 'GUARDIAN_CONSENT_NOT_RECORDED' });
    // Validation and re-encoding first: nothing is stored for a file that fails.
    const processed = await processPhoto(bytes);
    const token = randomUUID();
    const keys = photoKeys(ctx.organizationId, ctx.residentId, token);
    const sha256 = createHash('sha256').update(processed.image).digest('hex');
    let previous: { objectKey: string; thumbKey: string } | null = null;
    try {
      await storageCall(() => storage.put(keys.objectKey, processed.image));
      await storageCall(() => storage.put(keys.thumbKey, processed.thumb));
      await this.prisma.db.$transaction(async (tx) => {
        const account = await this.open(tx, ctx);
        const policy = this.effectivePolicy(account.resident.organization.residentPhotoPolicy);
        if (policy === 'OFF') throw new ConflictException({ code: 'PHOTO_NOT_ENABLED' });
        const minor = isMinor(account.resident.dateOfBirth, new Date());
        const profile = await tx.residentProfile.findUnique({ where: this.onboardingWhere(ctx) });
        // Resident acknowledgement is never enough: management must have recorded the guardian's consent.
        if (minor && !profile?.guardianConsentRecordedAt)
          throw new ConflictException({ code: 'GUARDIAN_CONSENT_NOT_RECORDED' });
        const recent = await tx.auditEvent.count({
          where: {
            organizationId: ctx.organizationId,
            targetType: 'resident',
            targetId: ctx.residentId,
            action: { in: PHOTO_ACTIONS },
            occurredAt: { gt: new Date(Date.now() - 3_600_000) },
          },
        });
        if (recent >= PHOTO_UPLOADS_PER_HOUR)
          throw new HttpException({ code: 'PHOTO_RATE_LIMITED' }, 429);
        const open = await tx.residentProfileCorrection.count({
          where: {
            organizationId: ctx.organizationId,
            residentId: ctx.residentId,
            section: 'PHOTO',
            resolvedAt: null,
          },
        });
        const current = await tx.residentPhoto.findFirst({
          where: { ...this.scope(ctx), removedAt: null },
        });
        // A photograph management has already accepted is changed only through a request, like any verified detail.
        if (current && profile?.detailsVerifiedAt && !open)
          throw new ConflictException({ code: 'SECTION_VERIFIED' });
        previous = current ? { objectKey: current.objectKey, thumbKey: current.thumbKey } : null;
        const data = {
          objectKey: keys.objectKey,
          thumbKey: keys.thumbKey,
          bytes: processed.image.length,
          thumbBytes: processed.thumb.length,
          width: processed.width,
          height: processed.height,
          sha256,
          guardianConsentAt: minor ? (profile?.guardianConsentRecordedAt ?? null) : null,
          uploadedAt: new Date(),
          removedAt: null,
        };
        await tx.residentPhoto.upsert({
          where: this.onboardingWhere(ctx),
          create: { ...data, residentId: ctx.residentId, organizationId: ctx.organizationId },
          update: data,
        });
        await this.audit(
          tx,
          ctx,
          current ? 'resident_profile.photo_replaced' : 'resident_profile.photo_uploaded',
          {
            bytes: processed.image.length,
            width: processed.width,
            height: processed.height,
            minor,
          },
        );
      });
    } catch (error) {
      // Nothing points at these objects. Remove them now; if that fails too, the sweep script finds them.
      await this.discard(storage, keys);
      throw error;
    }
    const old = previous as { objectKey: string; thumbKey: string } | null;
    if (old) await this.discard(storage, old);
    return { uploaded: true, bytes: processed.image.length };
  }

  /** Best effort after commit: a leftover object is unreachable (no row points at it) and is logged for cleanup. */
  private async discard(storage: PhotoStorage, keys: { objectKey: string; thumbKey: string }) {
    const results = await Promise.allSettled([
      storage.delete(keys.objectKey),
      storage.delete(keys.thumbKey),
    ]);
    if (results.some((r) => r.status === 'rejected'))
      log.error('resident photo object cleanup failed', { context: 'resident-photo' });
  }

  async removePhoto(ctx: ResidentAuthContext) {
    const storage = this.requireStorage();
    const removed = await this.prisma.db.$transaction(async (tx) => {
      const account = await this.open(tx, ctx);
      if (this.effectivePolicy(account.resident.organization.residentPhotoPolicy) === 'REQUIRED')
        throw new ConflictException({ code: 'PHOTO_REQUIRED_BY_HOSTEL' });
      const current = await tx.residentPhoto.findFirst({
        where: { ...this.scope(ctx), removedAt: null },
      });
      if (!current) return null;
      await tx.residentPhoto.update({
        where: this.onboardingWhere(ctx),
        data: { removedAt: new Date() },
      });
      await this.audit(tx, ctx, 'resident_profile.photo_removed');
      return { objectKey: current.objectKey, thumbKey: current.thumbKey };
    });
    if (removed) await this.discard(storage, removed);
    return { removed: Boolean(removed) };
  }

  /** The signed-in resident's own photograph; nobody else's is reachable from a resident session. */
  async ownPhoto(ctx: ResidentAuthContext) {
    return this.readPhoto(ctx.organizationId, ctx.residentId, 'full');
  }

  async readPhoto(organizationId: string, residentId: string, size: 'full' | 'thumb') {
    const storage = this.requireStorage();
    const row = await this.prisma.db.residentPhoto.findFirst({
      where: { organizationId, residentId, removedAt: null },
      select: { objectKey: true, thumbKey: true },
    });
    if (!row) throw notFound();
    const body = await storageCall(() =>
      storage.get(size === 'thumb' ? row.thumbKey : row.objectKey),
    );
    if (!body) throw notFound();
    return body;
  }
}
