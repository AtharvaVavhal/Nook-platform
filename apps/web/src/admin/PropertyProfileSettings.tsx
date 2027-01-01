import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { EmptyState, ErrorState, LoadingState, useAsync } from '../finance/shared';
import { OpsApiError, opsApi, request, unwrap, type ApiResponse } from '../ops/opsApi';
import { opsLinks } from '../ops/opsRoute';
import { Field, FormError, Tag, useGuardedAction } from '../ops/ui';
import {
  serverErrors,
  validate,
  valuesFrom,
  type FieldErrors,
  type FieldName,
  type FormValues,
  type PropertyProfileView,
} from './propertyProfile';

const path = (id: string) => `/properties/${encodeURIComponent(id)}/profile`;
const getProfile = (id: string) =>
  request<ApiResponse<PropertyProfileView>>('GET', path(id)).then(unwrap);

/** Settings → Property address. Owner only: the API refuses everyone else. */
export function PropertyProfileSettings() {
  const properties = useAsync(() => opsApi.inventory.properties.list(), []);
  const [chosen, setChosen] = useState('');
  const unsaved = useRef(false);
  const active = (properties.data ?? []).filter((p) => !p.archivedAt);
  const propertyId = active.some((p) => p.id === chosen) ? chosen : (active[0]?.id ?? '');

  function select(event: ChangeEvent<HTMLSelectElement>) {
    if (unsaved.current && !window.confirm('Discard the changes you have not saved?')) return;
    unsaved.current = false;
    setChosen(event.target.value);
  }

  return (
    <section className="fin-card" aria-labelledby="profile-title">
      <h2 id="profile-title">Property address and contact</h2>
      <p>
        The address and reception number of each property. A hostel ID card will print them later.
      </p>
      {properties.loading ? <LoadingState label="Loading properties…" /> : null}
      {properties.error ? (
        <ErrorState message={properties.error} onRetry={properties.reload} />
      ) : null}
      {properties.data && active.length === 0 ? (
        <EmptyState
          title="No properties yet"
          hint="Add a property, then enter its address here."
          action={<a href={opsLinks.properties}>Manage properties</a>}
        />
      ) : null}
      {propertyId ? (
        <div className="ops-form">
          <Field label="Property">
            <select value={propertyId} onChange={select}>
              {active.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.code})
                </option>
              ))}
            </select>
          </Field>
          {/* Keyed, so one property's answer or typing can never appear under another. */}
          <ProfileLoader key={propertyId} propertyId={propertyId} unsaved={unsaved} />
        </div>
      ) : null}
    </section>
  );
}

type Unsaved = { current: boolean };

function ProfileLoader({ propertyId, unsaved }: { propertyId: string; unsaved: Unsaved }) {
  const profile = useAsync(() => getProfile(propertyId), [propertyId]);
  if (profile.error) return <ErrorState message={profile.error} onRetry={profile.reload} />;
  if (!profile.data) return <LoadingState label="Loading the address…" />;
  return <ProfileForm initial={profile.data} unsaved={unsaved} />;
}

function ProfileForm({ initial, unsaved }: { initial: PropertyProfileView; unsaved: Unsaved }) {
  const [view, setView] = useState(initial);
  const [values, setValues] = useState<FormValues>(() => valuesFrom(initial));
  const [errors, setErrors] = useState<FieldErrors>({});
  const [saved, setSaved] = useState(false);
  const { busy, error, setError, run } = useGuardedAction();
  const form = useRef<HTMLFormElement>(null);

  const set = (field: FieldName) => (event: ChangeEvent<HTMLInputElement>) => {
    const value = event.target.value;
    unsaved.current = true;
    setSaved(false);
    setValues((current) => ({ ...current, [field]: value }));
    setErrors((current) => ({ ...current, [field]: undefined }));
  };

  // Focus the first marked field once the fields are marked and enabled again (a disabled field cannot take focus).
  const focusWanted = useRef(false);
  useEffect(() => {
    if (!focusWanted.current || busy) return;
    focusWanted.current = false;
    form.current?.querySelector<HTMLInputElement>('input[aria-invalid="true"]')?.focus();
  }, [errors, busy]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaved(false);
    setError(null);
    const checked = validate(values);
    setErrors(checked.errors);
    if (Object.keys(checked.errors).length > 0) {
      focusWanted.current = true;
      return;
    }
    await run(async () => {
      try {
        const next = await request<ApiResponse<PropertyProfileView>>(
          'PUT',
          path(view.propertyId),
          checked.input,
        ).then(unwrap);
        setView(next);
        setValues(valuesFrom(next));
        setSaved(true);
        unsaved.current = false;
      } catch (failure) {
        const named = serverErrors(failure instanceof OpsApiError ? failure.details : undefined);
        if (Object.keys(named).length === 0) throw failure;
        setErrors(named);
        focusWanted.current = true;
        throw new Error('The address was not saved. Check the marked fields.');
      }
    });
  }

  const input = (
    field: FieldName,
    label: string,
    props: React.InputHTMLAttributes<HTMLInputElement> = {},
  ) => (
    <Field label={label} error={errors[field]}>
      <input {...props} name={field} value={values[field]} onChange={set(field)} disabled={busy} />
    </Field>
  );

  return (
    <form className="ops-form" ref={form} onSubmit={submit} noValidate>
      <dl className="ops-kv">
        <dt>Registered property name</dt>
        <dd>{view.propertyName}</dd>
        <dt>Profile</dt>
        <dd>
          <Tag>{view.complete ? 'Complete' : 'Incomplete'}</Tag>{' '}
          {view.complete
            ? 'Address and reception number are saved.'
            : 'Save address line 1, city, state, PIN code and reception number.'}
        </dd>
      </dl>
      {input('displayName', 'Display name (optional)')}
      {input('addressLine1', 'Address line 1', { required: true, autoComplete: 'address-line1' })}
      {input('addressLine2', 'Address line 2 (optional)', { autoComplete: 'address-line2' })}
      <div className="ops-grid">
        {input('city', 'City', { required: true, autoComplete: 'address-level2' })}
        {input('state', 'State', { required: true, autoComplete: 'address-level1' })}
        {input('pinCode', 'PIN code', {
          required: true,
          inputMode: 'numeric',
          autoComplete: 'postal-code',
        })}
      </div>
      {input('contactPhone', 'Reception contact number', {
        required: true,
        type: 'tel',
        autoComplete: 'tel',
      })}
      <FormError message={error} />
      {saved ? (
        <p className="auth-notice" role="status">
          Saved.
        </p>
      ) : null}
      <div className="ops-actions">
        <button type="submit" className="primary-button" disabled={busy}>
          {busy ? 'Saving…' : 'Save address'}
        </button>
      </div>
    </form>
  );
}
