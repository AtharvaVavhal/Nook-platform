import { api } from '../../api/index.js';
import { hrefs } from '../../lib/route.js';
import { useResource } from '../../lib/useResource.js';
import { Banner } from '../../ui/Feedback.js';

/**
 * A pending photograph action for hostels that require one. It appears only while the server says one is missing, and it
 * disappears the moment a photograph is saved. It is quiet by design: if the status cannot be loaded, nothing is shown and
 * nothing else on the dashboard is affected.
 */
export function PhotoAction() {
  const status = useResource((s) => api.photoStatus(s), []);
  if (status.state.status !== 'ready') return null;
  const { policy, status: state } = status.state.data;
  if (policy !== 'REQUIRED') return null;
  if (state === 'MISSING')
    return (
      <Banner tone="warning" role="status">
        Your hostel needs a photo of you.{' '}
        <a className="rp-link" href={hrefs.profile}>
          Add your photo
        </a>
      </Banner>
    );
  if (state === 'AWAITING_GUARDIAN_CONSENT')
    return (
      <Banner tone="info" role="status">
        Your photo can be added once your hostel has recorded your parent or guardian’s consent.
        Please ask your hostel.
      </Banner>
    );
  return null;
}
