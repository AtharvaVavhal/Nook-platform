import { useEffect, useId, useRef, useState } from 'react';
import { api } from '../../api/index.js';
import { asApiError } from '../../api/errors.js';
import { Button } from '../../ui/Button.js';
import { Icon } from '../../ui/Icon.js';
import { Sheet } from './Sheet.js';

const OUT = 512;
const MAX_IN = 5 * 1024 * 1024;
const FRAME = 280;
const NUDGE = 16;

const ERRORS: Record<string, string> = {
  PHOTO_TOO_LARGE: 'That picture is larger than 5 MB. Please choose a smaller one.',
  PHOTO_TYPE_UNSUPPORTED: 'Please use a JPG, PNG or WebP picture.',
  PHOTO_CORRUPT: 'We couldn’t read that picture. Please try another.',
  PHOTO_EMPTY: 'That file is empty. Please try another picture.',
  PHOTO_RATE_LIMITED: 'Too many tries. Please wait a while and try again.',
  GUARDIAN_CONSENT_NOT_RECORDED:
    'Your hostel has not recorded your parent or guardian’s consent yet, so a photo can’t be added.',
  PHOTO_STORAGE_UNAVAILABLE:
    'We couldn’t save your photo just now. Nothing else is affected and your details are safe. Please try again in a few minutes. You can carry on without it for now: your hostel will ask for it later, and you can add it from Profile.',
  SECTION_VERIFIED: 'Your hostel has accepted your details. Ask for a correction to change this.',
};

/**
 * Photograph control inside "Complete your information". A large circular preview, "Take photo" and "Gallery" actions, and a bottom
 * sheet to position and zoom a square crop (drag, arrow keys, or the on-screen move and zoom buttons: nothing needs a drag). The
 * picture is shrunk and re-encoded on the phone first; the server checks and re-encodes it again. Held in memory only.
 */
export function PhotoPicker({
  policy,
  present,
  minor,
  consentRecorded,
  disabled,
  onChanged,
  onSaved,
  onDefer,
}: {
  policy: 'OPTIONAL' | 'REQUIRED';
  present: boolean;
  minor: boolean;
  /** Management has recorded the guardian’s consent. A resident’s own say-so is not enough for someone under 18. */
  consentRecorded: boolean;
  disabled: boolean;
  onChanged: () => Promise<void> | void;
  /** Called once the server has confirmed the photograph was stored (drives the header's "Saved"). */
  onSaved?: () => void;
  /** Shown beside the retry advice when storage is unavailable, so the resident can leave this for later without being stuck. */
  onDefer?: () => void;
}) {
  const titleId = useId();
  const [current, setCurrent] = useState<string | null>(null);
  // A replacement leaves `present` true, so count uploads to fetch the new photograph.
  const [uploads, setUploads] = useState(0);
  const [bitmap, setBitmap] = useState<ImageBitmap | null>(null);
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const blocked = minor && !consentRecorded;
  const [busy, setBusy] = useState<'upload' | 'remove' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [storageDown, setStorageDown] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);

  // Show the saved photograph, fetched with the session cookie (there is no public address for it).
  useEffect(() => {
    if (!present) {
      setCurrent(null);
      return;
    }
    const controller = new AbortController();
    let url: string | null = null;
    api
      .photo(controller.signal)
      .then((blob) => {
        url = URL.createObjectURL(blob);
        setCurrent(url);
      })
      .catch(() => setCurrent(null));
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [present, uploads]);

  const scale = bitmap ? (FRAME / Math.min(bitmap.width, bitmap.height)) * zoom : 1;
  const clamp = (o: { x: number; y: number }) => {
    if (!bitmap) return o;
    const mx = Math.max(0, (bitmap.width * scale - FRAME) / 2);
    const my = Math.max(0, (bitmap.height * scale - FRAME) / 2);
    return { x: Math.min(mx, Math.max(-mx, o.x)), y: Math.min(my, Math.max(-my, o.y)) };
  };

  useEffect(() => {
    const c = canvas.current;
    if (!c || !bitmap) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const o = clamp(offset);
    const k = c.width / FRAME;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(
      bitmap,
      (FRAME / 2 - (bitmap.width * scale) / 2 + o.x) * k,
      (FRAME / 2 - (bitmap.height * scale) / 2 + o.y) * k,
      bitmap.width * scale * k,
      bitmap.height * scale * k,
    );
  }, [bitmap, zoom, offset]);

  async function choose(file: File | undefined) {
    setError(null);
    if (!file) return;
    if (file.size > MAX_IN) return setError(ERRORS.PHOTO_TOO_LARGE!);
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type))
      return setError(ERRORS.PHOTO_TYPE_UNSUPPORTED!);
    try {
      const decoded = await createImageBitmap(file, { imageOrientation: 'from-image' });
      setBitmap(decoded);
      setZoom(1);
      setOffset({ x: 0, y: 0 });
    } catch {
      setError(ERRORS.PHOTO_CORRUPT!);
    }
  }

  function closeSheet() {
    if (busy) return;
    setBitmap(null);
    setError(null);
    setStorageDown(false);
  }

  async function upload() {
    if (!bitmap || busy) return;
    setBusy('upload');
    setError(null);
    try {
      const out = document.createElement('canvas');
      out.width = OUT;
      out.height = OUT;
      const ctx = out.getContext('2d')!;
      const k = OUT / FRAME;
      const o = clamp(offset);
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, OUT, OUT);
      ctx.drawImage(
        bitmap,
        (FRAME / 2 - (bitmap.width * scale) / 2 + o.x) * k,
        (FRAME / 2 - (bitmap.height * scale) / 2 + o.y) * k,
        bitmap.width * scale * k,
        bitmap.height * scale * k,
      );
      const blob = await new Promise<Blob | null>((r) => out.toBlob(r, 'image/jpeg', 0.85));
      if (!blob) throw new Error('encode');
      await api.uploadPhoto(blob);
      setStorageDown(false);
      setBitmap(null);
      setUploads((n) => n + 1);
      onSaved?.();
      await onChanged();
    } catch (failure) {
      const e = asApiError(failure);
      setStorageDown(e.code === 'PHOTO_STORAGE_UNAVAILABLE');
      setError(
        (e.code && ERRORS[e.code]) ||
          'We couldn’t upload your photo. Your details are safe. Please try again.',
      );
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    if (busy) return;
    setBusy('remove');
    setError(null);
    try {
      await api.removePhoto();
      await onChanged();
    } catch (failure) {
      const e = asApiError(failure);
      setError(
        e.code === 'PHOTO_REQUIRED_BY_HOSTEL'
          ? 'Your hostel needs a photo. You can replace it instead.'
          : 'We couldn’t remove your photo. Please try again.',
      );
    } finally {
      setBusy(null);
    }
  }

  const move = (dx: number, dy: number) => setOffset((o) => clamp({ x: o.x + dx, y: o.y + dy }));
  const dpr = typeof window === 'undefined' ? 1 : Math.min(2, window.devicePixelRatio || 1);
  const pick = (e: React.ChangeEvent<HTMLInputElement>) => {
    void choose(e.target.files?.[0]);
    e.target.value = '';
  };

  return (
    <fieldset className="rp-ob-photo" disabled={disabled || blocked}>
      <legend>
        <span className="rp-ob-photo__title">
          <span className="rp-ob-icon">
            <Icon name="camera" />
          </span>
          Your photo
        </span>
        {present ? (
          <span className="rp-tag rp-tag--ok">
            <Icon name="check" />
            Added
          </span>
        ) : blocked ? (
          <span className="rp-tag">Waiting for consent</span>
        ) : policy === 'REQUIRED' ? (
          <span className="rp-tag rp-tag--req">Required</span>
        ) : (
          <span className="rp-tag">Optional</span>
        )}
      </legend>
      <div className="rp-ob-photo__row">
        <div className="rp-ob-photo__avatar" data-has={current ? true : undefined}>
          {current ? <img src={current} alt="Your saved photo" /> : <Icon name="user" />}
          {current ? (
            <span className="rp-ob-photo__badge" aria-hidden="true">
              <Icon name="check" />
            </span>
          ) : null}
        </div>
        <p className="rp-ob-photo__privacy">
          <Icon name="lock" />
          <span>Only your hostel’s team can see it. Other residents never can.</span>
        </p>
      </div>
      {blocked ? (
        <ConsentNote>
          Because you’re under 18, your hostel needs to record your parent or guardian’s consent
          before a photo can be added. Please ask your hostel. You can carry on without a photo.
        </ConsentNote>
      ) : null}
      <div className="rp-ob-photo__actions">
        <label className="rp-btn rp-btn--secondary">
          <input
            type="file"
            accept="image/*"
            capture="user"
            className="rp-ob-file"
            onChange={pick}
          />
          <span>
            <Icon name="camera" />
            {present ? 'Retake' : 'Take photo'}
            {present ? <span className="rp-visually-hidden"> photo with camera</span> : null}
          </span>
        </label>
        <label className="rp-btn rp-btn--secondary">
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="rp-ob-file"
            onChange={pick}
          />
          <span>
            <Icon name="image" />
            {present ? 'Replace' : 'Gallery'}
            <span className="rp-visually-hidden">
              {present ? ' photo from gallery' : ' — choose a photo from your gallery'}
            </span>
          </span>
        </label>
        {present && policy !== 'REQUIRED' ? (
          <Button
            variant="ghost"
            size="small"
            onClick={() => void remove()}
            loading={busy === 'remove'}
            loadingLabel="Removing…"
          >
            <Icon name="trash" />
            Remove photo
          </Button>
        ) : null}
      </div>
      {error && !bitmap ? (
        <p className="rp-ob-field__err" role="alert">
          <Icon name="alert" />
          <span>{error}</span>
        </p>
      ) : null}
      {bitmap ? (
        <Sheet titleId={titleId} onClose={closeSheet}>
          <div className="rp-sheet__head">
            <h2 id={titleId} tabIndex={-1}>
              Adjust your photo
            </h2>
            <button
              type="button"
              className="rp-iconbtn rp-iconbtn--plain"
              aria-label="Close"
              onClick={closeSheet}
              disabled={!!busy}
            >
              <Icon name="close" />
            </button>
          </div>
          <div className="rp-ob-photo__crop">
            <div
              className="rp-ob-photo__frame"
              tabIndex={0}
              role="group"
              aria-label="Photo position. Use the arrow keys to move the picture, plus and minus to zoom."
              onKeyDown={(e) => {
                const step = {
                  ArrowLeft: [-12, 0],
                  ArrowRight: [12, 0],
                  ArrowUp: [0, -12],
                  ArrowDown: [0, 12],
                }[e.key];
                if (step) {
                  e.preventDefault();
                  move(step[0]!, step[1]!);
                } else if (e.key === '+' || e.key === '=') setZoom((z) => Math.min(3, z + 0.1));
                else if (e.key === '-') setZoom((z) => Math.max(1, z - 0.1));
              }}
            >
              <canvas
                ref={canvas}
                width={FRAME * dpr}
                height={FRAME * dpr}
                role="img"
                aria-label="Your picture, drag to position"
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId);
                  drag.current = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y };
                }}
                onPointerMove={(e) => {
                  if (drag.current)
                    setOffset(
                      clamp({
                        x: drag.current.ox + e.clientX - drag.current.x,
                        y: drag.current.oy + e.clientY - drag.current.y,
                      }),
                    );
                }}
                onPointerUp={() => (drag.current = null)}
                onPointerCancel={() => (drag.current = null)}
              />
              <span className="rp-ob-photo__mask" aria-hidden="true" />
              <span className="rp-ob-photo__ring" aria-hidden="true" />
            </div>
            <div className="rp-ob-photo__zoom">
              <button
                type="button"
                className="rp-iconbtn"
                aria-label="Zoom out"
                onClick={() => setZoom((z) => Math.max(1, +(z - 0.2).toFixed(2)))}
              >
                <Icon name="minus" />
              </button>
              <input
                type="range"
                aria-label="Zoom"
                min={1}
                max={3}
                step={0.05}
                value={zoom}
                onChange={(e) => setZoom(Number(e.target.value))}
              />
              <button
                type="button"
                className="rp-iconbtn"
                aria-label="Zoom in"
                onClick={() => setZoom((z) => Math.min(3, +(z + 0.2).toFixed(2)))}
              >
                <Icon name="plus" />
              </button>
            </div>
            <div className="rp-ob-photo__nudge" role="group" aria-label="Move picture">
              <button
                type="button"
                className="rp-iconbtn"
                aria-label="Move left"
                onClick={() => move(-NUDGE, 0)}
              >
                <Icon name="left" />
              </button>
              <button
                type="button"
                className="rp-iconbtn"
                aria-label="Move up"
                onClick={() => move(0, -NUDGE)}
              >
                <Icon name="up" />
              </button>
              <button
                type="button"
                className="rp-iconbtn"
                aria-label="Move down"
                onClick={() => move(0, NUDGE)}
              >
                <Icon name="down" />
              </button>
              <button
                type="button"
                className="rp-iconbtn"
                aria-label="Move right"
                onClick={() => move(NUDGE, 0)}
              >
                <Icon name="chevron" />
              </button>
            </div>
          </div>
          {error ? (
            <p className="rp-ob-field__err" role="alert">
              <Icon name="alert" />
              <span>
                {error}
                {storageDown ? (
                  <>
                    {' '}
                    <button
                      type="button"
                      className="rp-ob-link"
                      onClick={() => {
                        closeSheet();
                        onDefer?.();
                      }}
                      disabled={!!busy}
                    >
                      Not now
                    </button>
                  </>
                ) : null}
              </span>
            </p>
          ) : null}
          <div className="rp-sheet__actions">
            <Button variant="secondary" onClick={closeSheet} disabled={!!busy}>
              Cancel
            </Button>
            <Button
              onClick={() => void upload()}
              loading={busy === 'upload'}
              loadingLabel="Saving…"
            >
              {error ? 'Try again' : 'Use this photo'}
            </Button>
          </div>
        </Sheet>
      ) : null}
    </fieldset>
  );
}

function ConsentNote({ children }: { children: React.ReactNode }) {
  return (
    <p className="rp-ob-photo__consent" role="status">
      <Icon name="info" />
      <span>{children}</span>
    </p>
  );
}
