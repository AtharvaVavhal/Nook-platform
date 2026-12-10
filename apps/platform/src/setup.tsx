// The new-customer wizard. Every step is saved on the server as it is done, so closing the page loses nothing: opening
// `#/hostels/<id>/setup` again starts at the first step that is not finished. A temporary password is held in memory
// only, shown once, and gone on reload (reset the person's access to issue another).
import { useState } from 'react';
import { post } from './api';
import { firstOpenStep, profileInput, propertyInput, ownerInput, ROLE_LABELS } from './logic';
import {
  AccountTable,
  MANAGER_SCOPE,
  OWNER_FIELDS,
  OWNER_SCOPE,
  PanelForm,
  PROFILE_FIELDS,
  PROPERTY_FIELDS,
  StatePill,
  TemporaryPassword,
  type Hostel,
  type Issued,
} from './manage';
import { Heading } from './pages';
import { Loaded, useLoad, useSensitive } from './shared';

const STEP_NAMES = ['Details', 'People', 'Property', 'Review and activate'] as const;

function StepList({ current }: { current: number }) {
  return (
    <ol className="admin-steps" aria-label="Setup steps">
      {STEP_NAMES.map((name, index) => (
        <li
          key={name}
          aria-current={index + 1 === current ? 'step' : undefined}
          className={index + 1 < current ? 'admin-step-done' : undefined}
        >
          <span className="admin-step-number">{index + 1}</span> {name}
        </li>
      ))}
    </ol>
  );
}

const go = (hash: string) => {
  window.location.hash = hash;
};

export function SetupPage({ id }: { id: string }) {
  return id === 'new' ? <NewCustomer /> : <Resume id={id} />;
}

/** Step 1. Creating the hostel is the only thing that happens here; a second click finds the name taken. */
function NewCustomer() {
  const action = useSensitive();
  return (
    <>
      <p>
        <a className="auth-link" href="#/hostels">
          All hostels
        </a>
      </p>
      <Heading title="New customer" text="Step 1 of 4. The hostel starts in onboarding." />
      <StepList current={1} />
      {action.panels}
      <PanelForm
        title="Hostel details"
        text="Only the name is required. You can change these later."
        fields={PROFILE_FIELDS}
        submitLabel="Create hostel and continue"
        busy={action.busy}
        onCancel={() => go('#/hostels')}
        onSubmit={(values) =>
          void action.run(async () => {
            const created = await post<{ id: string }>('/hostels', profileInput(values));
            go(`#/hostels/${created.id}/setup`);
          })
        }
      />
    </>
  );
}

function Resume({ id }: { id: string }) {
  const hostel = useLoad<Hostel>(`/hostels/${encodeURIComponent(id)}`);
  return (
    <Loaded state={hostel}>
      {(data) => <Wizard key={data.id} data={data} reload={hostel.load} />}
    </Loaded>
  );
}

function Wizard({ data, reload }: { data: Hostel; reload: () => void }) {
  // Opens at the first unfinished step, once. After that only the buttons move it, so adding a person never jumps ahead.
  const [step, setChosen] = useState(() => firstOpenStep(data.onboarding));
  const action = useSensitive();
  const [issued, setIssued] = useState<Issued | null>(null);
  const [adding, setAdding] = useState<'owner' | 'manager' | null>(null);
  const base = `/hostels/${encodeURIComponent(data.id)}`;
  const owners = data.accounts.filter((a) => a.role === 'OWNER');
  const people = data.accounts.length;

  return (
    <>
      <p>
        <a className="auth-link" href="#/hostels">
          All hostels
        </a>
      </p>
      <Heading title={data.name} text={`New customer · step ${step} of 4`} />
      <div className="admin-toolbar">
        <StatePill state={data.state} />
      </div>
      <StepList current={step} />
      {action.panels}
      {issued ? <TemporaryPassword issued={issued} onDone={() => setIssued(null)} /> : null}

      {step === 1 ? (
        <PanelForm
          title="Hostel details"
          fields={PROFILE_FIELDS}
          initial={Object.fromEntries(
            PROFILE_FIELDS.map((f) => [f.name, String(data[f.name as keyof Hostel] ?? '')]),
          )}
          submitLabel="Save and continue"
          busy={action.busy}
          onCancel={() => setChosen(2)}
          onSubmit={(values) =>
            void action.run(async () => {
              await post(`${base}/profile`, profileInput(values));
              reload();
              setChosen(2);
            })
          }
        />
      ) : null}

      {step === 2 ? (
        <>
          <section className="admin-panel">
            <h2>People</h2>
            <p className="page-description">
              Each person gets a temporary password that works once, for 24 hours. Give it to them
              privately; they choose their own at first sign-in. Nothing is sent by e-mail.
            </p>
            <p className="admin-note">{OWNER_SCOPE}</p>
            <p className="admin-note">{MANAGER_SCOPE}</p>
            <div className="admin-toolbar">
              <button type="button" className="primary-button" onClick={() => setAdding('owner')}>
                Add owner
              </button>
              <button type="button" className="outline-button" onClick={() => setAdding('manager')}>
                Add manager
              </button>
            </div>
          </section>
          {adding ? (
            <PanelForm
              key={adding}
              title={`Add ${ROLE_LABELS[adding === 'owner' ? 'OWNER' : 'PROPERTY_MANAGER']!.toLowerCase()}`}
              text={adding === 'owner' ? OWNER_SCOPE : MANAGER_SCOPE}
              fields={OWNER_FIELDS}
              submitLabel="Create account"
              busy={action.busy}
              onCancel={() => setAdding(null)}
              onSubmit={(values) =>
                void action.run(async () => {
                  const created = await post<Issued>(
                    `${base}/${adding === 'owner' ? 'owners' : 'managers'}`,
                    ownerInput(values),
                  );
                  setAdding(null);
                  setIssued(created);
                  reload();
                })
              }
            />
          ) : null}
          {people > 0 ? (
            <AccountTable accounts={data.accounts} reload={reload} />
          ) : (
            <p>No one added yet. Add the owner to continue.</p>
          )}
        </>
      ) : null}

      {step === 3 ? (
        <>
          <section className="admin-panel">
            <h2>Property</h2>
            <p className="page-description">
              A code and a name is enough. The owner adds floors, rooms and beds in the Nook staff
              app after signing in.
            </p>
            {data.properties.length > 0 ? (
              <ul className="admin-sessions">
                {data.properties.map((property) => (
                  <li key={property.id}>
                    <span>{property.name}</span>
                    <strong>{property.code}</strong>
                  </li>
                ))}
              </ul>
            ) : null}
          </section>
          <PanelForm
            key={data.properties.length}
            title={data.properties.length ? 'Add another property' : 'Add the first property'}
            fields={PROPERTY_FIELDS}
            submitLabel="Add property"
            busy={action.busy}
            onCancel={() => setChosen(2)}
            onSubmit={(values) =>
              void action.run(async () => {
                await post(`${base}/properties`, propertyInput(values));
                action.setNotice('Property added.');
                reload();
              })
            }
          />
        </>
      ) : null}

      {step === 4 ? (
        <>
          <section className="admin-panel">
            <h2>Readiness</h2>
            <ul className="admin-sessions">
              <li>
                <span>Owner account created</span>
                <strong>{data.onboarding.ownerAssigned ? 'Done' : 'To do'}</strong>
              </li>
              <li>
                <span>Property added</span>
                <strong>{data.onboarding.propertyAdded ? 'Done' : 'To do'}</strong>
              </li>
              <li>
                <span>Owner has signed in and chosen a password</span>
                <strong>{data.onboarding.ownerSignedIn ? 'Done' : 'Not yet'}</strong>
              </li>
            </ul>
            <p className="admin-note">
              The owner can sign in before activation, so you can check access first. It does not
              block activation.
            </p>
          </section>
          {data.state === 'ONBOARDING' ? (
            <PanelForm
              title={`Activate ${data.name}`}
              text="The hostel goes live: registration opens and automatic rent invoices start from this month."
              fields={[
                { name: 'confirmName', label: `Type "${data.name}" to confirm`, required: true },
              ]}
              submitLabel="Activate hostel"
              busy={action.busy}
              onCancel={() => go(`#/hostels/${data.id}`)}
              onSubmit={(values) =>
                void action.run(async () => {
                  await post(`${base}/activate`, values);
                  go(`#/hostels/${data.id}`);
                })
              }
            />
          ) : (
            <p className="admin-ok">This hostel is already {data.state.toLowerCase()}.</p>
          )}
        </>
      ) : null}

      <div className="auth-actions admin-wizard-nav">
        {step > 1 ? (
          <button type="button" className="outline-button" onClick={() => setChosen(step - 1)}>
            Back
          </button>
        ) : null}
        {step === 2 ? (
          <button
            type="button"
            className="primary-button"
            disabled={owners.length === 0 || issued !== null}
            onClick={() => setChosen(3)}
          >
            Continue
          </button>
        ) : null}
        {step === 3 ? (
          <button
            type="button"
            className="primary-button"
            disabled={data.properties.length === 0}
            onClick={() => setChosen(4)}
          >
            Continue
          </button>
        ) : null}
        <button type="button" className="auth-link" onClick={() => go(`#/hostels/${data.id}`)}>
          Save and finish later
        </button>
      </div>
    </>
  );
}
