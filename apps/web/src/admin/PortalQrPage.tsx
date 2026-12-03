import { useState } from 'react';
import './portalQr.css';
import { useAuth } from '../auth/AuthContext';
import { fileStem, portalUrl, qrModules, qrPngBlob, qrSvg } from './portalQr';

function save(blob: Blob, name: string) {
  const href = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = href;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

/** The signed-in hostel's own permanent QR. The id comes from the session, so no other hostel's can be asked for. */
export function PortalQrPage() {
  const { state } = useAuth();
  const organization = state.status === 'authenticated' ? state.user.organization : null;
  const [notice, setNotice] = useState('');

  if (!organization?.publicId) {
    return (
      <section className="fin-card">
        <p role="status">The QR code is not available yet. Refresh the page and try again.</p>
      </section>
    );
  }
  const url = portalUrl(organization.publicId);
  const modules = qrModules(url);
  const svg = qrSvg(modules);
  const stem = fileStem(organization.name);

  return (
    <section className="fin-card portal-qr" aria-labelledby="portal-qr-title">
      <h2 id="portal-qr-title">{organization.name}</h2>
      <img
        className="portal-qr__preview"
        src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`}
        alt={`QR code opening the Resident Portal for ${organization.name}`}
        width="280"
        height="280"
      />
      <p className="portal-qr__url">{url}</p>
      <div className="fin-actions">
        <button
          type="button"
          className="primary-button"
          onClick={() =>
            qrPngBlob(modules)
              .then((blob) => save(blob, `${stem}.png`))
              .catch(() => setNotice('Could not create the PNG. Use the SVG instead.'))
          }
        >
          Download PNG
        </button>
        <button
          type="button"
          className="outline-button"
          onClick={() => save(new Blob([svg], { type: 'image/svg+xml' }), `${stem}.svg`)}
        >
          Download SVG
        </button>
        <button
          type="button"
          className="outline-button"
          onClick={() =>
            navigator.clipboard
              .writeText(url)
              .then(() => setNotice('Link copied.'))
              .catch(() => setNotice('Could not copy. Select the link and copy it.'))
          }
        >
          Copy link
        </button>
      </div>
      <p role="status">{notice}</p>
      <p className="fin-note">
        This code is permanent. It only opens the Resident Portal: residents still sign in with
        their own phone number. Scan a printed sample before printing posters.
      </p>
    </section>
  );
}
