import { useCallback, useState } from 'react';
import { ErrorState, LoadingState, useAsync } from '../finance/shared';
import { opsApi, type OnboardingContact, type SectionStatus } from './opsApi';
import { ResidentAvatar } from '../components/ResidentAvatar';
import { dateOnly } from './opsFormat';
import { photoExplanation } from './photoStatus';

const WHO: Record<SectionStatus, string> = {
  NOT_PROVIDED: 'Not provided',
  SUBMITTED: 'Submitted by resident',
  VERIFIED: 'Verified by management',
};
const OCCUPATION: Record<string, string> = {
  STUDENT: 'Student',
  WORKING: 'Working professional',
  OTHER: 'Other',
};

const contactLine = (c: OnboardingContact | null) =>
  c ? [c.name, c.relation ? `(${c.relation})` : null, c.phone].filter(Boolean).join(' ') : '—';

/** Resident-submitted onboarding information inside the existing resident profile. Photographs and numbers are for staff only. */
export function useOnboardingProfile(residentId: string) {
  return useAsync(
    useCallback(() => opsApi.residents.onboardingProfile(residentId), [residentId]),
    [residentId],
  );
}

export function OnboardingProfileCard({
  residentId,
  residentName,
  query,
}: {
  residentId: string;
  residentName: string;
  query: ReturnType<typeof useOnboardingProfile>;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [reference, setReference] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const p = query.data;

  async function act(key: string, run: () => Promise<unknown>) {
    if (busy) return;
    setBusy(key);
    setProblem(null);
    try {
      await run();
      query.reload();
    } catch (e) {
      setProblem(e instanceof Error ? e.message : 'That did not work. Please try again.');
    } finally {
      setBusy(null);
    }
  }

  const section = (
    which: 'DETAILS' | 'CONTACTS',
    status: SectionStatus,
    verifiedAt: string | null,
  ) => (
    <p className="onb-who">
      <span className={`fin-tag onb-${status.toLowerCase()}`}>{WHO[status]}</span>
      {verifiedAt ? <span> · {dateOnly(verifiedAt)}</span> : null}
      {status === 'SUBMITTED' ? (
        <button
          type="button"
          className="fin-btn"
          disabled={busy !== null}
          onClick={() =>
            void act(`v-${which}`, () => opsApi.residents.verifySection(residentId, which))
          }
        >
          {busy === `v-${which}` ? 'Verifying…' : 'Mark as verified'}
        </button>
      ) : null}
      {status === 'VERIFIED' ? (
        <button
          type="button"
          className="fin-btn"
          disabled={busy !== null}
          onClick={() =>
            void act(`r-${which}`, () => opsApi.residents.reopenSection(residentId, which))
          }
        >
          {busy === `r-${which}` ? 'Reopening…' : 'Let resident edit again'}
        </button>
      ) : null}
    </p>
  );

  return (
    <section className="profile-card" aria-labelledby="onboarding-profile-heading">
      <h3 id="onboarding-profile-heading" className="profile-section-title">
        Resident-submitted information
      </h3>
      {query.loading && !p ? <LoadingState label="Loading onboarding information…" /> : null}
      {query.error ? <ErrorState message={query.error} onRetry={query.reload} /> : null}
      {problem ? (
        <p className="fin-note" role="alert">
          {problem}
        </p>
      ) : null}
      {p ? (
        <>
          <dl className="ops-kv">
            <dt>Onboarding</dt>
            <dd>{p.completion.onboardingCompleted ? 'Completed' : 'Not completed yet'}</dd>
            <dt>Information</dt>
            <dd>{WHO[p.completion.details]}</dd>
            <dt>Contacts</dt>
            <dd>{WHO[p.completion.contacts]}</dd>
            <dt>Photograph</dt>
            <dd>
              {p.completion.photo === 'PROVIDED'
                ? 'Provided'
                : photoExplanation(p.completion.photoStatus)}
            </dd>
            {p.completion.guardianAcknowledged !== null ? (
              <>
                <dt>Guardian acknowledgement</dt>
                <dd>
                  {p.completion.guardianAcknowledged
                    ? 'Recorded, as stated by the resident (not verified with the guardian)'
                    : 'Pending (under 18)'}
                </dd>
                <dt>Guardian consent</dt>
                <dd>
                  {p.completion.guardianConsentRecorded
                    ? 'Recorded by management'
                    : 'Not recorded: no photograph can be added'}
                </dd>
              </>
            ) : null}
          </dl>

          {p.openCorrections.length ? (
            <div className="onb-corrections" role="group" aria-label="Pending correction requests">
              <h4>Pending correction requests</h4>
              <ul>
                {p.openCorrections.map((c) => (
                  <li key={c.id}>
                    <strong>
                      {c.section === 'DETAILS'
                        ? 'Information'
                        : c.section === 'CONTACTS'
                          ? 'Contacts'
                          : 'Photograph'}
                    </strong>
                    {' · '}
                    {dateOnly(c.requestedAt)}
                    <blockquote>{c.message}</blockquote>
                    <button
                      type="button"
                      className="fin-btn"
                      disabled={busy !== null}
                      onClick={() =>
                        void act(`c-${c.id}`, () =>
                          opsApi.residents.resolveCorrection(residentId, c.id),
                        )
                      }
                    >
                      {busy === `c-${c.id}` ? 'Resolving…' : 'Mark as resolved'}
                    </button>
                  </li>
                ))}
              </ul>
              <p className="fin-note">
                To let the resident change a verified section, use “Let resident edit again” below,
                then mark the request resolved.
              </p>
            </div>
          ) : null}

          <h4>Permanent address, education and work</h4>
          {p.details ? (
            <>
              {section('DETAILS', p.details.status, p.details.verifiedAt)}
              <dl className="ops-kv">
                <dt>Permanent address</dt>
                <dd>{p.details.address}</dd>
                <dt>Occupation</dt>
                <dd>
                  {p.details.occupation
                    ? (OCCUPATION[p.details.occupation] ?? p.details.occupation)
                    : '—'}
                </dd>
                {p.details.occupation === 'STUDENT' ? (
                  <>
                    <dt>Institution</dt>
                    <dd>{p.details.institution ?? '—'}</dd>
                    <dt>Course</dt>
                    <dd>{p.details.course ?? '—'}</dd>
                    <dt>Year of study</dt>
                    <dd>{p.details.academicYear ?? '—'}</dd>
                  </>
                ) : null}
                {p.details.occupation === 'WORKING' ? (
                  <>
                    <dt>Company</dt>
                    <dd>{p.details.employer ?? '—'}</dd>
                    <dt>Designation</dt>
                    <dd>{p.details.designation ?? '—'}</dd>
                  </>
                ) : null}
              </dl>
            </>
          ) : (
            <p>Not provided yet.</p>
          )}

          <h4>Parent, guardian and emergency contacts</h4>
          <dl className="ops-kv">
            <dt>Emergency contact on record</dt>
            <dd>
              {contactLine(p.emergencyContactOnRecord)}
              <small className="onb-tag"> Authoritative · kept by management</small>
            </dd>
          </dl>
          {p.emergencyDiffersFromRecord ? (
            <p role="status" className="onb-warn">
              The emergency contact the resident submitted is different from the one on record. The
              record above is used until you change it.
            </p>
          ) : null}
          {p.contacts ? (
            <>
              {section('CONTACTS', p.contacts.status, p.contacts.verifiedAt)}
              <dl className="ops-kv">
                <dt>Parent or guardian (submitted by resident)</dt>
                <dd>{contactLine(p.contacts.guardian)}</dd>
                <dt>Emergency contact (submitted by resident)</dt>
                <dd>
                  {p.contacts.sameAsGuardian
                    ? 'Same as parent or guardian'
                    : contactLine(p.contacts.emergency)}
                </dd>
                {p.contacts.extra ? (
                  <>
                    <dt>Additional contact (submitted by resident)</dt>
                    <dd>{contactLine(p.contacts.extra)}</dd>
                  </>
                ) : null}
              </dl>
            </>
          ) : (
            <p>Not provided yet.</p>
          )}

          {p.minor ? (
            <>
              <h4>Guardian consent (under 18)</h4>
              <p className="fin-note">
                A photograph of a resident under 18 can be added only after you record the consent
                of a parent or guardian. The resident’s own acknowledgement does not count. Nook
                stores only where the document is kept, not the document.
              </p>
              {p.guardianConsent ? (
                <p className="onb-who">
                  <span className="fin-tag onb-verified">Recorded by management</span>
                  <span>
                    {' '}
                    · {dateOnly(p.guardianConsent.recordedAt)}
                    {p.guardianConsent.reference ? ` · ${p.guardianConsent.reference}` : ''}
                  </span>
                  <button
                    type="button"
                    className="fin-btn"
                    disabled={busy !== null}
                    onClick={() => {
                      if (
                        window.confirm(
                          'Withdraw guardian consent? Any photograph held for this resident is removed too.',
                        )
                      )
                        void act('consent-revoke', () =>
                          opsApi.residents.revokeGuardianConsent(residentId),
                        );
                    }}
                  >
                    {busy === 'consent-revoke' ? 'Withdrawing…' : 'Withdraw consent'}
                  </button>
                </p>
              ) : (
                <form
                  className="onb-consent-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void act('consent-record', async () => {
                      await opsApi.residents.recordGuardianConsent(residentId, reference);
                      setReference('');
                    });
                  }}
                >
                  <label htmlFor="consent-reference">
                    Where is the signed consent kept?
                    <input
                      id="consent-reference"
                      value={reference}
                      maxLength={200}
                      onChange={(e) => setReference(e.target.value)}
                      placeholder="For example: signed form dated 5 Dec, admission file 12"
                    />
                  </label>
                  <button
                    type="submit"
                    className="fin-btn"
                    disabled={busy !== null || reference.trim().length < 3}
                  >
                    {busy === 'consent-record' ? 'Recording…' : 'Record guardian consent'}
                  </button>
                </form>
              )}
            </>
          ) : null}

          <h4>Photograph</h4>
          {p.photo ? (
            <div className="onb-photo">
              <ResidentAvatar
                residentId={residentId}
                name={residentName}
                hasPhoto
                version={Date.parse(p.photo.uploadedAt)}
                size="full"
                px={128}
              />
              <div>
                <p>
                  Added {dateOnly(p.photo.uploadedAt)}. Visible to hostel staff and the resident
                  only.
                </p>
                <button
                  type="button"
                  className="fin-btn"
                  disabled={busy !== null}
                  onClick={() => {
                    if (
                      window.confirm(
                        'Remove this photograph? The stored image is deleted. Use this for a removal request or when the resident has checked out.',
                      )
                    )
                      void act('photo-remove', () => opsApi.residents.removePhoto(residentId));
                  }}
                >
                  {busy === 'photo-remove' ? 'Removing…' : 'Remove photograph'}
                </button>
              </div>
            </div>
          ) : (
            <p role={p.completion.photoStatus === 'MISSING' ? 'status' : undefined}>
              {photoExplanation(p.completion.photoStatus)}
            </p>
          )}
        </>
      ) : null}
    </section>
  );
}
