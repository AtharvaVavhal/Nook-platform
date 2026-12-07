import { useState, type FormEvent } from 'react';
import { api } from '../../api/index.js';
import { asApiError } from '../../api/errors.js';
import type { Onboarding, ProfileDetails } from '../../api/types.js';
import { Banner } from '../../ui/Feedback.js';
import { Field, describe, issuesFrom, type Issues } from './fields.js';
import { PhotoPicker } from './PhotoPicker.js';
import { CorrectionAsk } from './CorrectionAsk.js';

export const INFO_FORM = 'rp-info-form';

const blank = (v: string | null | undefined) => v ?? '';

/** Screen 3 — Complete your information: permanent address, occupation and the photograph (optional or required, as the hostel decides). */
export function InformationScreen({
  data,
  busy,
  onSaved,
  onRefresh,
  onBusy,
}: {
  data: Onboarding;
  busy: boolean;
  onSaved: () => Promise<void>;
  onRefresh: () => Promise<void>;
  onBusy: (b: boolean) => void;
}) {
  const info = data.information;
  const d = info.details;
  const [v, setV] = useState<ProfileDetails>({
    addressLine1: blank(d?.addressLine1),
    addressLine2: blank(d?.addressLine2),
    city: blank(d?.city),
    district: blank(d?.district),
    state: blank(d?.state),
    pinCode: blank(d?.pinCode),
    country: blank(d?.country) || 'India',
    occupation: (d?.occupation as ProfileDetails['occupation'] | null | undefined) ?? '',
    institution: blank(d?.institution),
    course: blank(d?.course),
    academicYear: blank(d?.academicYear),
    employer: blank(d?.employer),
    designation: blank(d?.designation),
  });
  const [issues, setIssues] = useState<Issues>({});
  const [failure, setFailure] = useState<string | null>(null);
  const locked = info.detailsVerified;
  const set = (k: keyof ProfileDetails, value: string) => setV((x) => ({ ...x, [k]: value }));
  const text = (
    k: Exclude<keyof ProfileDetails, 'occupation'>,
    label: string,
    extra: Record<string, string> = {},
  ) => (
    <Field
      id={`i-${k}`}
      label={label}
      error={issues[k]}
      optional={k === 'addressLine2' || k === 'designation'}
    >
      <input
        id={`i-${k}`}
        value={v[k]}
        onChange={(e) => set(k, e.target.value)}
        disabled={locked || busy}
        aria-invalid={issues[k] ? true : undefined}
        aria-describedby={describe(`i-${k}`, issues[k])}
        {...extra}
      />
    </Field>
  );

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (locked) return onSaved();
    onBusy(true);
    setFailure(null);
    setIssues({});
    try {
      // Fields that do not apply to the chosen occupation are not sent.
      const student = v.occupation === 'STUDENT';
      const working = v.occupation === 'WORKING';
      await api.saveDetails(data.state.version, {
        ...v,
        institution: student ? v.institution : '',
        course: student ? v.course : '',
        academicYear: student ? v.academicYear : '',
        employer: working ? v.employer : '',
        designation: working ? v.designation : '',
      });
      await onSaved();
    } catch (error) {
      const err = asApiError(error);
      if (err.kind === 'badRequest' && err.issues.length) setIssues(issuesFrom(err));
      else if (err.code === 'SECTION_VERIFIED')
        setFailure('Your hostel has already verified these details.');
      else setFailure('We couldn’t save this. Your earlier progress is safe. Please try again.');
    } finally {
      onBusy(false);
    }
  }

  return (
    <form id={INFO_FORM} className="rp-ob-form" onSubmit={(e) => void submit(e)} noValidate>
      {locked ? (
        <Banner tone="info" role="status">
          Your hostel has verified these details. To change something, ask for a correction.
        </Banner>
      ) : null}
      <fieldset className="rp-ob-group" disabled={locked}>
        <legend>Permanent address</legend>
        {text('addressLine1', 'Address line 1', { autoComplete: 'address-line1' })}
        {text('addressLine2', 'Address line 2', { autoComplete: 'address-line2' })}
        <div className="rp-ob-row">
          {text('city', 'City', { autoComplete: 'address-level2' })}
          {text('district', 'District')}
        </div>
        <div className="rp-ob-row">
          {text('state', 'State', { autoComplete: 'address-level1' })}
          {text('pinCode', 'PIN code', {
            inputMode: 'numeric',
            maxLength: '6',
            autoComplete: 'postal-code',
          })}
        </div>
        {text('country', 'Country', { autoComplete: 'country-name' })}
      </fieldset>
      <fieldset className="rp-ob-group" disabled={locked}>
        <legend>What do you do?</legend>
        <div className="rp-ob-choices" role="radiogroup" aria-label="Occupation">
          {(
            [
              ['STUDENT', 'Student'],
              ['WORKING', 'Working professional'],
              ['OTHER', 'Other'],
            ] as const
          ).map(([value, label]) => (
            <label key={value} data-on={v.occupation === value}>
              <input
                type="radio"
                name="occupation"
                value={value}
                checked={v.occupation === value}
                onChange={() => set('occupation', value)}
                disabled={locked || busy}
              />
              <span>{label}</span>
            </label>
          ))}
        </div>
        {issues.occupation ? (
          <small className="rp-ob-field__err" role="alert">
            {issues.occupation}
          </small>
        ) : null}
        {v.occupation === 'STUDENT' ? (
          <>
            {text('institution', 'College or institution')}
            {text('course', 'Course')}
            {text('academicYear', 'Year of study')}
          </>
        ) : null}
        {v.occupation === 'WORKING' ? (
          <>
            {text('employer', 'Company or organisation')}
            {text('designation', 'Designation')}
          </>
        ) : null}
      </fieldset>
      {info.photo.policy !== 'OFF' ? (
        <PhotoPicker
          policy={info.photo.policy}
          present={info.photo.present}
          minor={info.minor}
          consentRecorded={info.photo.guardianConsentRecorded}
          disabled={busy}
          onChanged={onRefresh}
        />
      ) : null}
      {failure ? (
        <Banner tone="warning" role="alert">
          {failure}
        </Banner>
      ) : null}
      {locked ? <CorrectionAsk section="DETAILS" onAsked={onRefresh} /> : null}
      <p className="rp-onboarding__note">
        We collect only what your hostel needs to run your stay. We never ask for Aadhaar or other
        ID here.
      </p>
    </form>
  );
}
