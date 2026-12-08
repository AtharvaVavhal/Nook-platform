import { useEffect, useRef, useState } from 'react';
import { api } from '../../api/index.js';
import { asApiError } from '../../api/errors.js';
import { Button } from '../../ui/Button.js';
import { Icon } from '../../ui/Icon.js';

const OUT = 512;
const MAX_IN = 5 * 1024 * 1024;
const FRAME = 260;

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
 * Photograph control inside "Complete your information". Take a picture or choose one, drag and zoom to crop a square, then
 * upload. The picture is shrunk and re-encoded on the phone first; the server checks and re-encodes it again.
 */
export function PhotoPicker({
  policy,
  present,
  minor,
  consentRecorded,
  disabled,
  onChanged,
  onDefer,
}: {
  policy: 'OPTIONAL' | 'REQUIRED';
  present: boolean;
  minor: boolean;
  /** Management has recorded the guardian’s consent. A resident’s own say-so is not enough for someone under 18. */
  consentRecorded: boolean;
  disabled: boolean;
  onChanged: () => Promise<void> | void;
  /** Shown beside the retry advice when storage is unavailable, so the resident can leave this for later without being stuck. */
  onDefer?: () => void;
}) {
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
    ctx.clearRect(0, 0, FRAME, FRAME);
    ctx.drawImage(
      bitmap,
      FRAME / 2 - (bitmap.width * scale) / 2 + o.x,
      FRAME / 2 - (bitmap.height * scale) / 2 + o.y,
      bitmap.width * scale,
      bitmap.height * scale,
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

  return (
    <fieldset className="rp-ob-photo" disabled={disabled || blocked}>
      <legend>
        Your photo
        {policy === 'REQUIRED' ? null : <span className="rp-ob-field__opt"> · optional</span>}
      </legend>
      <p className="rp-onboarding__note">
        Only your hostel’s team can see it. Other residents never can. It’s used to recognise you,
        and nothing else.
      </p>
      {blocked ? (
        <p className="rp-onboarding__note" role="status">
          Because you are under 18, your hostel needs to record your parent or guardian’s consent
          before a photo can be added. Please ask your hostel. You can carry on without a photo.
        </p>
      ) : null}
      {bitmap ? (
        <div className="rp-ob-photo__crop">
          <canvas
            ref={canvas}
            width={FRAME}
            height={FRAME}
            role="img"
            aria-label="Drag to position your photo"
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
          />
          <label className="rp-ob-photo__zoom">
            Zoom
            <input
              type="range"
              min={1}
              max={3}
              step={0.05}
              value={zoom}
              onChange={(e) => setZoom(Number(e.target.value))}
            />
          </label>
          <div className="rp-ob-photo__row">
            <Button variant="ghost" size="small" onClick={() => setBitmap(null)} disabled={!!busy}>
              Cancel
            </Button>
            <Button
              size="small"
              onClick={() => void upload()}
              loading={busy === 'upload'}
              loadingLabel="Uploading…"
            >
              Use this photo
            </Button>
          </div>
        </div>
      ) : (
        <div className="rp-ob-photo__row">
          <div className="rp-ob-photo__avatar" aria-hidden={current ? undefined : true}>
            {current ? <img src={current} alt="Your saved photo" /> : <Icon name="user" />}
          </div>
          <div className="rp-ob-photo__actions">
            <label className="rp-btn rp-btn--secondary rp-btn--small">
              <input
                type="file"
                accept="image/*"
                capture="user"
                className="rp-ob-file"
                onChange={(e) => {
                  void choose(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
              <span>Take a photo</span>
            </label>
            <label className="rp-btn rp-btn--secondary rp-btn--small">
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                className="rp-ob-file"
                onChange={(e) => {
                  void choose(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
              <span>{present ? 'Choose a different one' : 'Choose from gallery'}</span>
            </label>
            {present && policy !== 'REQUIRED' ? (
              <Button
                variant="ghost"
                size="small"
                onClick={() => void remove()}
                loading={busy === 'remove'}
                loadingLabel="Removing…"
              >
                Remove
              </Button>
            ) : null}
          </div>
        </div>
      )}
      {error ? (
        <p className="rp-ob-field__err" role="alert">
          {error}
          {!bitmap ? null : (
            <>
              {' '}
              <button type="button" className="rp-ob-link" onClick={() => void upload()}>
                Try again
              </button>
            </>
          )}
          {storageDown && onDefer ? (
            <>
              {' '}
              <button
                type="button"
                className="rp-ob-link"
                onClick={() => {
                  setBitmap(null);
                  setError(null);
                  setStorageDown(false);
                  onDefer();
                }}
              >
                Not now
              </button>
            </>
          ) : null}
        </p>
      ) : null}
    </fieldset>
  );
}
