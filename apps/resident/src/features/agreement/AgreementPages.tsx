import { useRef, useState, type FormEvent } from 'react';
import { api } from '../../api/index.js';
import { asApiError } from '../../api/errors.js';
import { formatDate, formatDateTime, formatInr } from '../../lib/format.js';
import { hrefs } from '../../lib/route.js';
import { useResource } from '../../lib/useResource.js';
import { Banner, EmptyState, ErrorState, SkeletonCard, SkeletonRows } from '../../ui/Feedback.js';
import { Button } from '../../ui/Button.js';
import { Card, DefList, PageHeader } from '../../ui/Layout.js';
import { STATUS_LABEL, nameMatches } from './agreementRules.js';

function monthText(month: string): string {
  const [y, m] = month.split('-');
  const date = new Date(Date.UTC(Number(y), Number(m) - 1, 1));
  return date.toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

export function AgreementListPage() {
  const { state, reload } = useResource((s) => api.agreements(s), []);
  return (
    <div className="rp-stack rp-stack--lg">
      <PageHeader
        title="Agreement"
        subtitle="Your hostel stay agreement and its earlier versions."
      />
      <a className="rp-link" href={hrefs.stay}>
        Back to My Stay
      </a>
      {state.status === 'loading' && (
        <Card>
          <SkeletonRows label="Loading your agreements" />
        </Card>
      )}
      {state.status === 'error' && (
        <Card>
          <ErrorState error={state.error} onRetry={reload} />
        </Card>
      )}
      {state.status === 'ready' &&
        (state.data.length === 0 ? (
          <Card>
            <EmptyState
              icon="receipt"
              title="No agreement yet"
              text="Your hostel has not sent you an agreement. You will see it here when it does."
            />
          </Card>
        ) : (
          <Card flush>
            <ul className="rp-list">
              {state.data.map((a) => (
                <li key={a.id}>
                  <a className="rp-row" href={hrefs.agreementDetail(a.id)}>
                    <span>
                      <strong>
                        {a.title}, version {a.agreementNo}
                      </strong>
                      <br />
                      <span className="rp-muted">
                        {STATUS_LABEL[a.status]} · sent {formatDate(a.issuedAt)}
                      </span>
                    </span>
                  </a>
                </li>
              ))}
            </ul>
          </Card>
        ))}
    </div>
  );
}

export function AgreementDetailPage({ id }: { id: string }) {
  const { state, reload } = useResource((s) => api.agreement(id, s), [id]);
  return (
    <div className="rp-stack rp-stack--lg">
      <PageHeader title="Agreement" />
      <a className="rp-link" href={hrefs.agreement}>
        All agreements
      </a>
      {state.status === 'loading' && <SkeletonCard lines={6} label="Loading the agreement" />}
      {state.status === 'error' && (
        <Card>
          <ErrorState error={state.error} onRetry={reload} />
        </Card>
      )}
      {state.status === 'ready' && (
        <AgreementBody agreementId={id} data={state.data} onChanged={reload} />
      )}
    </div>
  );
}

function AgreementBody({
  agreementId,
  data,
  onChanged,
}: {
  agreementId: string;
  data: import('../../api/types.js').AgreementDetail;
  onChanged: () => void;
}) {
  const [typed, setTyped] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const inFlight = useRef(false);
  const t = data.terms;
  const matches = nameMatches(typed, t.residentName);

  async function accept(event: FormEvent) {
    event.preventDefault();
    if (inFlight.current || !matches || !confirmed) return;
    inFlight.current = true;
    setSubmitting(true);
    setMessage(null);
    try {
      await api.acceptAgreement(agreementId, typed);
      onChanged();
    } catch (e) {
      const err = asApiError(e);
      setMessage(
        err.code === 'AGREEMENT_NAME_MISMATCH'
          ? 'Type your full name exactly as it is written in the agreement.'
          : err.code === 'AGREEMENT_NOT_OPEN'
            ? 'This agreement was replaced by a newer version. Go back and open the latest one.'
            : 'We could not record your acceptance. Please try again.',
      );
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }

  async function download() {
    setDownloading(true);
    setMessage(null);
    try {
      const blob = await api.agreementPdf(agreementId);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `agreement-v${data.agreementNo}.pdf`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch {
      setMessage('The document could not be downloaded. Please try again.');
    } finally {
      setDownloading(false);
    }
  }

  return (
    <>
      {data.status === 'SUPERSEDED' && (
        <Banner tone="info">
          This is an earlier version, kept for your records. A newer version replaced it
          {data.supersededAt ? ` on ${formatDate(data.supersededAt)}` : ''}.
        </Banner>
      )}
      {data.status === 'ACCEPTED' && (
        <Banner tone="info" role="status">
          You accepted this agreement on {formatDateTime(data.acceptedAt)} by typing “
          {data.acceptedName}”.
        </Banner>
      )}
      <Card title={data.title}>
        <p className="rp-muted">
          Version {data.agreementNo} · sent {formatDate(data.issuedAt)}
        </p>
        <h3>Your details</h3>
        <DefList
          rows={[
            { label: 'Name', value: t.residentName },
            {
              label: 'Room and bed',
              value: `${t.propertyName}, room ${t.roomLabel}, bed ${t.bedLabel}`,
            },
            {
              label: 'Stay',
              value: `From ${formatDate(t.startDate)}${t.endDate ? ` to ${formatDate(t.endDate)}` : ', no end date'}`,
            },
            {
              label: 'Monthly rent',
              value: `${formatInr(t.monthlyRent)} from ${monthText(t.rentFromMonth)}`,
            },
            ...t.upcomingRent.map((c) => ({
              label: `From ${monthText(c.effectiveMonth)}`,
              value: formatInr(c.amount),
            })),
            { label: 'Security deposit', value: formatInr(t.securityDeposit) },
            { label: 'Notice before leaving', value: `${t.noticePeriodDays} days` },
          ]}
        />
        <h3>Terms</h3>
        <ol className="rp-agreement-clauses">
          {data.clauses.map((c, i) => (
            <li key={i}>{c}</li>
          ))}
        </ol>
        <p className="rp-muted">
          These details were fixed when your hostel sent this agreement. If your rent or deposit
          changes later, your hostel may send you a new version.
        </p>
        <Button
          variant="secondary"
          onClick={() => void download()}
          loading={downloading}
          loadingLabel="Preparing…"
        >
          Download PDF
        </Button>
      </Card>

      {data.status === 'ISSUED' && data.canAccept && (
        <Card title="Accept this agreement">
          <form onSubmit={(e) => void accept(e)} noValidate>
            <p>
              You accept by typing your full name while signed in. This is a digital
              acknowledgement. It is not an Aadhaar eSign or a digital signature certificate.
            </p>
            <div className="rp-field">
              <label className="rp-field__label" htmlFor="agreement-name">
                Type your full name: {t.residentName}
              </label>
              <input
                id="agreement-name"
                className="rp-field__input"
                autoComplete="off"
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
              />
              {typed && !matches && (
                <p className="rp-field__error">Type the name exactly as shown above.</p>
              )}
            </div>
            <div className="rp-field">
              <label className="rp-check">
                <input
                  type="checkbox"
                  checked={confirmed}
                  onChange={(e) => setConfirmed(e.target.checked)}
                />{' '}
                I have read this agreement and I accept it.
              </label>
            </div>
            {message && (
              <Banner tone="error" role="alert">
                {message}
              </Banner>
            )}
            <Button
              type="submit"
              disabled={!matches || !confirmed}
              loading={submitting}
              loadingLabel="Saving…"
            >
              Accept agreement
            </Button>
          </form>
        </Card>
      )}
      {data.status === 'ISSUED' && !data.canAccept && (
        <Banner tone="warning">
          {data.cannotAcceptReason === 'GUARDIAN_WORKFLOW_REQUIRED'
            ? 'This agreement needs a guardian to accept it. Please speak to your hostel.'
            : 'You cannot accept this agreement right now. Please speak to your hostel.'}
        </Banner>
      )}
      {message && data.status !== 'ISSUED' && (
        <Banner tone="error" role="alert">
          {message}
        </Banner>
      )}
    </>
  );
}

/** Home card: only when an agreement is waiting for the resident. */
export function AgreementNotice() {
  const { state } = useResource((s) => api.agreements(s), []);
  if (state.status !== 'ready') return null;
  const open = state.data.find((a) => a.status === 'ISSUED');
  if (!open) return null;
  return (
    <Banner tone="info" role="status">
      Your hostel has sent you an agreement to read and accept.{' '}
      <a className="rp-link" href={hrefs.agreementDetail(open.id)}>
        Read and accept
      </a>
    </Banner>
  );
}
