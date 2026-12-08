import { useRef } from 'react';
import { api } from '../../api/index.js';
import type { PhotoStatus } from '../../api/types.js';
import '../onboarding/onboarding.css';
import { useResource } from '../../lib/useResource.js';
import { Banner, ErrorState, SkeletonCard } from '../../ui/Feedback.js';
import { Card } from '../../ui/Layout.js';
import { CorrectionAsk } from '../onboarding/CorrectionAsk.js';
import { PhotoPicker } from '../onboarding/PhotoPicker.js';

/**
 * The photograph on My Profile, available whenever the resident is signed in, long after onboarding. It is the same picker and the
 * same server route as the wizard, so every rule is the server's, not this screen's: a resident under 18 cannot add one until
 * management has recorded the guardian's consent, and a hostel that requires a photograph cannot have it removed by the resident.
 * Nothing here restarts onboarding.
 */
export function PhotoCard() {
  const status = useResource((s) => api.photoStatus(s), []);
  // After a save the status is read again. Keep the last one on screen meanwhile, so the picker is not torn down.
  const last = useRef<PhotoStatus | null>(null);
  if (status.state.status === 'ready') last.current = status.state.data;
  if (status.state.status === 'loading' && !last.current)
    return <SkeletonCard lines={3} label="Loading your photo" />;
  if (status.state.status === 'error')
    return (
      <Card title="Photograph">
        <ErrorState error={status.state.error} onRetry={status.reload} />
      </Card>
    );
  const s = last.current!;
  // The hostel does not use photographs (or has not switched them on): nothing to show.
  if (s.policy === 'OFF') return null;
  const awaiting = s.status === 'AWAITING_GUARDIAN_CONSENT';
  return (
    <Card title="Photograph">
      <div className="rp-stack">
        {s.status === 'MISSING' ? (
          <Banner tone="warning" role="status">
            Your hostel needs a photo of you. Please add one below.
          </Banner>
        ) : null}
        {awaiting ? (
          <Banner tone="info" role="status">
            Because you are under 18, your hostel needs to record your parent or guardian’s consent
            before a photo can be added. Please ask your hostel. Nothing else is needed from you
            until then.
          </Banner>
        ) : (
          <PhotoPicker
            policy={s.policy}
            present={s.present}
            minor={s.minor}
            consentRecorded={s.guardianConsentRecorded}
            disabled={s.replaceLocked}
            onChanged={status.reload}
            onDefer={() => undefined}
          />
        )}
        {s.replaceLocked ? (
          <>
            <p className="rp-field__hint">
              Your hostel has accepted your details, so your photo changes through a request.
            </p>
            <CorrectionAsk section="PHOTO" onAsked={async () => status.reload()} />
          </>
        ) : null}
      </div>
    </Card>
  );
}
