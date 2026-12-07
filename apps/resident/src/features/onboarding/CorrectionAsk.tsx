import { useState } from 'react';
import { api } from '../../api/index.js';
import { Button } from '../../ui/Button.js';

/** "Ask for a correction": the way to change something your hostel has already verified. Nothing is edited directly. */
export function CorrectionAsk({
  section,
  onAsked,
}: {
  section: 'DETAILS' | 'CONTACTS' | 'PHOTO';
  onAsked: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState('');
  const [state, setState] = useState<'idle' | 'busy' | 'sent' | 'failed'>('idle');
  if (state === 'sent')
    return (
      <p className="rp-onboarding__note" role="status">
        Thanks. Your hostel has your request and will update this for you.
      </p>
    );
  if (!open)
    return (
      <button type="button" className="rp-ob-link" onClick={() => setOpen(true)}>
        Ask for a correction
      </button>
    );
  return (
    <div className="rp-ob-ask">
      <label htmlFor={`ask-${section}`}>What needs to change?</label>
      <textarea
        id={`ask-${section}`}
        rows={3}
        maxLength={1000}
        value={message}
        onChange={(e) => setMessage(e.target.value)}
      />
      {state === 'failed' ? (
        <small className="rp-ob-field__err" role="alert">
          We couldn’t send that. Please try again.
        </small>
      ) : null}
      <Button
        size="small"
        variant="secondary"
        disabled={message.trim().length < 3}
        loading={state === 'busy'}
        loadingLabel="Sending…"
        onClick={async () => {
          setState('busy');
          try {
            await api.requestCorrection(section, message.trim());
            setState('sent');
            await onAsked();
          } catch {
            setState('failed');
          }
        }}
      >
        Send to my hostel
      </Button>
    </div>
  );
}
