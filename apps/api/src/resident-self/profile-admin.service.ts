import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { AuthenticatedContext } from '../auth/auth.types.js';
import { PrismaService } from '../database/prisma.service.js';
import type { Prisma } from '../generated/client.js';
import { auditRequestId } from '../observability/request-context.js';
import { maskPhone, normalizeIndianMobile } from '../resident-auth/phone.js';
import { isMinor } from './profile.rules.js';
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
  ) {}

  private async resident(organizationId: string, residentId: string) {
    const r = await this.prisma.db.resident.findFirst({
      where: { id: residentId, organizationId },
      select: {
        id: true,
        dateOfBirth: true,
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
        guardianAcknowledged: minor ? Boolean(profile?.guardianAcknowledgedAt) : null,
      },
      minor,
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
