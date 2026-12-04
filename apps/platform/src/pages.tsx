import { useState } from 'react';
import { post } from './api';
import { PasswordForm, RecoveryCodes } from './auth';
import { Loaded, useLoad, useSensitive, when } from './shared';

export function Heading({ title, text }: { title: string; text: string }) {
  return (
    <header className="page-heading">
      <div>
        <p className="eyebrow violet">NOOK PLATFORM</p>
        <h1>{title}</h1>
        <p className="page-description">{text}</p>
      </div>
    </header>
  );
}

export function NotBuilt({
  title,
  phase,
  items,
}: {
  title: string;
  phase: number;
  items: string[];
}) {
  return (
    <>
      <Heading title={title} text="This section has no data or actions yet." />
      <div className="empty-state">
        <p className="environment-badge">NOT BUILT YET · PHASE {phase}</p>
        <h2>Planned for this page</h2>
        <ul className="admin-planned">
          {items.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </div>
    </>
  );
}

interface AuditEvent {
  id: string;
  occurredAt: string;
  action: string;
  actor: string | null;
  targetType: string;
  result: string | null;
}

export function AuditPage() {
  const state = useLoad<AuditEvent[]>('/audit-events');
  return (
    <>
      <Heading
        title="Audit Logs"
        text="The latest 50 platform administrator events. Hostel activity is not shown here."
      />
      <Loaded state={state}>
        {(events) =>
          events.length === 0 ? (
            <p>No events yet.</p>
          ) : (
            <div className="inventory-table-wrap" tabIndex={0}>
              <table className="inventory-table">
                <thead>
                  <tr>
                    <th scope="col">When</th>
                    <th scope="col">Administrator</th>
                    <th scope="col">Action</th>
                    <th scope="col">Target</th>
                    <th scope="col">Result</th>
                  </tr>
                </thead>
                <tbody>
                  {events.map((event) => (
                    <tr key={event.id}>
                      <td>{when(event.occurredAt)}</td>
                      <td>{event.actor ?? 'Not signed in / command line'}</td>
                      <td>{event.action.replace(/^platform\./, '')}</td>
                      <td>{event.targetType.replace('platform_', '')}</td>
                      <td>
                        <span className={`admin-result admin-result-${event.result}`}>
                          {event.result ?? '—'}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        }
      </Loaded>
    </>
  );
}

interface Session {
  id: string;
  createdAt: string;
  lastSeenAt: string;
  current: boolean;
}

export function SettingsPage() {
  const sessions = useLoad<Session[]>('/sessions');
  const [codes, setCodes] = useState<string[] | null>(null);
  const action = useSensitive();

  return (
    <>
      <Heading title="Settings" text="Your password, recovery codes and signed-in sessions." />
      {action.panels}

      <section className="admin-panel">
        <h2>Sessions</h2>
        <Loaded state={sessions}>
          {(rows) => (
            <ul className="admin-sessions">
              {rows.map((session) => (
                <li key={session.id}>
                  <span>
                    Signed in {when(session.createdAt)} · last active {when(session.lastSeenAt)}
                  </span>
                  {session.current ? (
                    <span className="environment-badge">THIS DEVICE</span>
                  ) : (
                    <button
                      type="button"
                      className="outline-button"
                      onClick={() =>
                        void action.run(async () => {
                          await post(`/sessions/${session.id}/revoke`);
                          action.setNotice('Session ended.');
                          sessions.load();
                        })
                      }
                    >
                      End session
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Loaded>
      </section>

      <section className="admin-panel">
        <h2>Recovery codes</h2>
        {codes ? (
          <RecoveryCodes codes={codes} onDone={() => setCodes(null)} />
        ) : (
          <>
            <p className="page-description">Making new codes cancels all old ones.</p>
            <button
              type="button"
              className="outline-button"
              onClick={() =>
                void action.run(async () => {
                  const result = await post<{ recoveryCodes: string[] }>('/recovery-codes');
                  setCodes(result.recoveryCodes);
                })
              }
            >
              Make new codes
            </button>
          </>
        )}
      </section>

      <section className="admin-panel">
        <h2>Password</h2>
        <PasswordForm
          onDone={() => action.setNotice('Password changed. Other sessions were ended.')}
        />
      </section>
    </>
  );
}
