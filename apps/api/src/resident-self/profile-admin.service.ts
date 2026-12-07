import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { AuthenticatedContext } from '../auth/auth.types.js';
import { PrismaService } from '../database/prisma.service.js';
import type { Prisma } from '../generated/client.js';
import { auditRequestId } from '../observability/request-context.js';
import { maskPhone, normalizeIndianMobile } from '../resident-auth/phone.js';
import { log } from '../observability/json-logger.js';
import { isMinor, photoStatus } from './profile.rules.js';
import { ResidentProfileService } from './profile.service.js';
import { PHOTO_STORAGE, storageCall, type PhotoStorage } from './photo.storage.js';

type Section = 'DETAILS' | 'CONTACTS';
const key = (organizationId: string, residentId: string) => ({
  residentId_organizationId: { residentId, organizationId },
});

/** Staff view of what a resident submitted, plus verify / reopen / resolve. Every query is scoped to the caller's organization. */
@Injectable()
export class ResidentProfileAdminService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PHOTO_STORAGE) private readonly storage: PhotoStorage | null,
    @Inject(ResidentProfileService) private readonly profiles: ResidentProfileService,
  ) {}

  private async resident(organizationId: string, residentId: string) {
    const r = await this.prisma.db.resident.findFirst({
      where: { id: residentId, organizationId },
      select: {
        id: true,
        dateOfBirth: true,
        organization: { select: { residentPhotoPolicy: true } },
        emergencyContactName: true,
        emergencyContactPhone: true,
        emergencyContactRelation: true,
      },
    });
    if (!r) throw new NotFoundException('Resident not found');
    return r;
  }

  private audit(
    tx: Prisma.TransactionClient,
    auth: AuthenticatedContext,
    residentId: string,
    action: string,
    metadata: Prisma.InputJsonObject,
  ) {
    return tx.auditEvent.create({
      data: {
        organizationId: auth.organizationId,
        actorUserId: auth.userId,
        action,
        targetType: 'resident',
        targetId: residentId,
        requestId: auditRequestId(),
        reasonCode: null,
        metadata,
      },
    });
  }

  async read(organizationId: string, residentId: string) {
    const resident = await this.resident(organizationId, residentId);
    const [profile, photo, corrections, onboarding] = await Promise.all([
      this.prisma.db.residentProfile.findUnique({ where: key(organizationId, residentId) }),
      this.prisma.db.residentPhoto.findFirst({
        where: { organizationId, residentId, removedAt: null },
        select: { uploadedAt: true, guardianConsentAt: true },
      }),
      this.prisma.db.residentProfileCorrection.findMany({
        where: { organizationId, residentId, resolvedAt: null },
        orderBy: { createdAt: 'asc' },
        select: { id: true, section: true, message: true, createdAt: true },
      }),
      this.prisma.db.residentOnboarding.findUnique({
        where: key(organizationId, residentId),
        select: { completedAt: true, step: true },
      }),
    ]);
    const phone = (p: string | null | undefined) => (p ? maskPhone(p) : null);
    const contact = (name?: string | null, relation?: string | null, p?: string | null) =>
      name || p ? { name: name ?? null, relation: relation ?? null, phone: phone(p) } : null;
    const sectionStatus = (submitted?: Date | null, verified?: Date | null) =>
      verified ? 'VERIFIED' : submitted ? 'SUBMITTED' : 'NOT_PROVIDED';
    const details = sectionStatus(profile?.detailsSubmittedAt, profile?.detailsVerifiedAt);
    const contacts = sectionStatus(profile?.contactsSubmittedAt, profile?.contactsVerifiedAt);
    const minor = isMinor(resident.dateOfBirth, new Date());
    // The resident record's own emergency contact (kept by management) is the authoritative one. What the resident submits
    // is shown beside it, never over it, and flagged when the two disagree.
    const onRecord = contact(
      resident.emergencyContactName,
      resident.emergencyContactRelation,
      resident.emergencyContactPhone,
    );
    const submittedEmergency = profile?.emergencySameAsGuardian
      ? profile.guardianPhone
      : profile?.emergencyPhone;
    const samePhone = (a?: string | null, b?: string | null) =>
      normalizeIndianMobile(a ?? '') === normalizeIndianMobile(b ?? '');
    return {
      completion: {
        onboardingCompleted: Boolean(onboarding?.completedAt),
        details,
        contacts,
        photo: photo ? 'PROVIDED' : 'NOT_PROVIDED',
        // What the hostel should do about it: MISSING (required, resident can add it), AWAITING_GUARDIAN_CONSENT (record consent first), NOT_REQUIRED.
        photoStatus: photoStatus({
          policy: resident.organization.residentPhotoPolicy,
          hasPhoto: Boolean(photo),
          minor,
          guardianConsentRecorded: Boolean(profile?.guardianConsentRecordedAt),
        }),
        photoPolicy: resident.organization.residentPhotoPolicy,
        guardianAcknowledged: minor ? Boolean(profile?.guardianAcknowledgedAt) : null,
        guardianConsentRecorded: minor ? Boolean(profile?.guardianConsentRecordedAt) : null,
      },
      minor,
      // Recorded by management against a document the hostel holds. The resident's own acknowledgement is separate.
      guardianConsent:
        minor && profile?.guardianConsentRecordedAt
          ? {
              recordedAt: profile.guardianConsentRecordedAt.toISOString(),
              reference: profile.guardianConsentReference,
            }
          : null,
      emergencyContactOnRecord: onRecord,
      emergencyDiffersFromRecord:
        Boolean(resident.emergencyContactPhone) &&
        Boolean(submittedEmergency) &&
        !samePhone(resident.emergencyContactPhone, submittedEmergency),
      details: profile?.detailsSubmittedAt
        ? {
            status: details,
            verifiedAt: profile.detailsVerifiedAt?.toISOString() ?? null,
            submittedAt: profile.detailsSubmittedAt.toISOString(),
            address: [
              profile.addressLine1,
              profile.addressLine2,
              profile.city,
              profile.district,
              profile.state,
              profile.pinCode,
              profile.country,
            ]
              .filter(Boolean)
              .join(', '),
            occupation: profile.occupation,
            institution: profile.institution,
            course: profile.course,
            academicYear: profile.academicYear,
            employer: profile.employer,
            designation: profile.designation,
          }
        : null,
      contacts: profile?.contactsSubmittedAt
        ? {
            status: contacts,
            verifiedAt: profile.contactsVerifiedAt?.toISOString() ?? null,
            submittedAt: profile.contactsSubmittedAt.toISOString(),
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
            guardianAcknowledgedAt: profile.guardianAcknowledgedAt?.toISOString() ?? null,
          }
        : null,
      photo: photo
        ? {
            uploadedAt: photo.uploadedAt.toISOString(),
            guardianConsent: photo.guardianConsentAt !== null,
          }
        : null,
      openCorrections: corrections.map((c) => ({
        id: c.id,
        section: c.section,
        message: c.message,
        requestedAt: c.createdAt.toISOString(),
      })),
    };
  }

  private parseSection(raw: string): Section {
    if (raw !== 'DETAILS' && raw !== 'CONTACTS') throw new NotFoundException();
    return raw;
  }

  /** Management accepts what the resident submitted. Nothing is copied over the resident record. */
  async verify(auth: AuthenticatedContext, residentId: string, rawSection: string) {
    const section = this.parseSection(rawSection);
    await this.resident(auth.organizationId, residentId);
    return this.prisma.db.$transaction(async (tx) => {
      const profile = await tx.residentProfile.findUnique({
        where: key(auth.organizationId, residentId),
      });
      const submitted =
        section === 'DETAILS' ? profile?.detailsSubmittedAt : profile?.contactsSubmittedAt;
      if (!profile || !submitted) throw new ConflictException({ code: 'SECTION_NOT_SUBMITTED' });
      const data =
        section === 'DETAILS'
          ? { detailsVerifiedAt: new Date(), detailsVerifiedBy: auth.userId }
          : { contactsVerifiedAt: new Date(), contactsVerifiedBy: auth.userId };
      await tx.residentProfile.update({ where: key(auth.organizationId, residentId), data });
      await this.audit(tx, auth, residentId, 'resident_profile.section_verified', { section });
      return { verified: true };
    });
  }

  /** Lets the resident edit a verified section again (e.g. after a correction request). */
  async reopen(auth: AuthenticatedContext, residentId: string, rawSection: string) {
    const section = this.parseSection(rawSection);
    await this.resident(auth.organizationId, residentId);
    return this.prisma.db.$transaction(async (tx) => {
      const profile = await tx.residentProfile.findUnique({
        where: key(auth.organizationId, residentId),
      });
      if (!profile) throw new ConflictException({ code: 'SECTION_NOT_SUBMITTED' });
      const data =
        section === 'DETAILS'
          ? { detailsVerifiedAt: null, detailsVerifiedBy: null }
          : { contactsVerifiedAt: null, contactsVerifiedBy: null };
      await tx.residentProfile.update({ where: key(auth.organizationId, residentId), data });
      await this.audit(tx, auth, residentId, 'resident_profile.section_reopened', { section });
      return { reopened: true };
    });
  }

  async resolveCorrection(auth: AuthenticatedContext, residentId: string, correctionId: string) {
    await this.resident(auth.organizationId, residentId);
    return this.prisma.db.$transaction(async (tx) => {
      const updated = await tx.residentProfileCorrection.updateMany({
        where: {
          id: correctionId,
          organizationId: auth.organizationId,
          residentId,
          resolvedAt: null,
        },
        data: { resolvedAt: new Date(), resolvedByUserId: auth.userId },
      });
      if (updated.count !== 1) throw new NotFoundException();
      await this.audit(tx, auth, residentId, 'resident_profile.correction_resolved', {});
      return { resolved: true };
    });
  }

  private async deleteObjects(keys: { objectKey: string; thumbKey: string }) {
    const storage = this.storage;
    if (!storage) return;
    const results = await Promise.allSettled([
      storage.delete(keys.objectKey),
      storage.delete(keys.thumbKey),
    ]);
    // A leftover object is unreachable (no row points at it); the sweep script removes it.
    if (results.some((r) => r.status === 'rejected'))
      log.error('resident photo object cleanup failed', { context: 'resident-photo' });
  }

  private reference(raw: unknown): string {
    const text = typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ') : '';
    // eslint-disable-next-line no-control-regex
    if (text.length < 3 || text.length > 200 || /[\u0000-\u001f\u007f]/.test(text))
      throw new BadRequestException({ code: 'INVALID_CONSENT_REFERENCE' });
    return text;
  }

  /**
   * Management records that a parent or guardian has consented, pointing at the document the hostel holds (for example
   * "Signed consent form dated 5 Dec, admission file 12"). Only for a resident under 18. Nook stores the pointer, not the document.
   */
  async recordGuardianConsent(
    auth: AuthenticatedContext,
    residentId: string,
    rawReference: unknown,
  ) {
    const reference = this.reference(rawReference);
    const resident = await this.resident(auth.organizationId, residentId);
    if (!isMinor(resident.dateOfBirth, new Date()))
      throw new ConflictException({ code: 'NOT_A_MINOR' });
    return this.prisma.db.$transaction(async (tx) => {
      await this.profiles.lockResident(tx, auth.organizationId, residentId);
      const data = {
        guardianConsentRecordedAt: new Date(),
        guardianConsentRecordedBy: auth.userId,
        guardianConsentReference: reference,
      };
      await tx.residentProfile.upsert({
        where: key(auth.organizationId, residentId),
        create: { residentId, organizationId: auth.organizationId, ...data },
        update: data,
      });
      // The reference text is not copied into the audit trail.
      await this.audit(tx, auth, residentId, 'resident_profile.guardian_consent_recorded', {});
      return { recorded: true };
    });
  }

  /** Withdraws recorded consent. Any photograph held for the minor is removed with it. */
  async revokeGuardianConsent(auth: AuthenticatedContext, residentId: string) {
    await this.resident(auth.organizationId, residentId);
    const removed = await this.prisma.db.$transaction(async (tx) => {
      await this.profiles.lockResident(tx, auth.organizationId, residentId);
      const profile = await tx.residentProfile.findUnique({
        where: key(auth.organizationId, residentId),
      });
      if (!profile?.guardianConsentRecordedAt)
        throw new ConflictException({ code: 'NO_CONSENT_RECORDED' });
      await tx.residentProfile.update({
        where: key(auth.organizationId, residentId),
        data: {
          guardianConsentRecordedAt: null,
          guardianConsentRecordedBy: null,
          guardianConsentReference: null,
        },
      });
      const photo = await tx.residentPhoto.findFirst({
        where: { organizationId: auth.organizationId, residentId, removedAt: null },
      });
      if (photo)
        await tx.residentPhoto.update({
          where: key(auth.organizationId, residentId),
          data: { removedAt: new Date() },
        });
      await this.audit(tx, auth, residentId, 'resident_profile.guardian_consent_revoked', {
        photoRemoved: Boolean(photo),
      });
      return photo ? { objectKey: photo.objectKey, thumbKey: photo.thumbKey } : null;
    });
    if (removed) await this.deleteObjects(removed);
    return { revoked: true, photoRemoved: Boolean(removed) };
  }

  /**
   * Staff removal of a photograph: a resident's removal request, or the hostel's retention routine after checkout. It works
   * whatever the hostel photo policy, because the hostel is the one deciding to stop holding the image.
   */
  async removePhoto(auth: AuthenticatedContext, residentId: string) {
    await this.resident(auth.organizationId, residentId);
    const removed = await this.prisma.db.$transaction(async (tx) => {
      await this.profiles.lockResident(tx, auth.organizationId, residentId);
      const photo = await tx.residentPhoto.findFirst({
        where: { organizationId: auth.organizationId, residentId, removedAt: null },
      });
      if (!photo) return null;
      await tx.residentPhoto.update({
        where: key(auth.organizationId, residentId),
        data: { removedAt: new Date() },
      });
      await this.audit(tx, auth, residentId, 'resident_profile.photo_removed_by_staff', {});
      return { objectKey: photo.objectKey, thumbKey: photo.thumbKey };
    });
    if (removed) await this.deleteObjects(removed);
    return { removed: Boolean(removed) };
  }

  async photo(organizationId: string, residentId: string, size: 'full' | 'thumb') {
    if (!this.storage) throw new NotFoundException();
    const row = await this.prisma.db.residentPhoto.findFirst({
      where: { organizationId, residentId, removedAt: null },
      select: { objectKey: true, thumbKey: true },
    });
    if (!row) throw new NotFoundException();
    const storage = this.storage;
    const body = await storageCall(() =>
      storage.get(size === 'thumb' ? row.thumbKey : row.objectKey),
    );
    if (!body) throw new NotFoundException();
    return body;
  }
}
