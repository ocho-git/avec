// How I show up to others: a picture, a name, a username that @ tags me by. A sheet inside the People panel.
// A picture is cropped to a square here and scaled down before it is sent, so what is sent is small.
import { useEffect, useRef, useState, type FormEvent, type PointerEvent as ReactPointerEvent } from 'react';
import type { Profile, RoomApi } from '../../auth/api.ts';
import { cleanUsername, cropSquare } from '../../model/people.ts';
import { Avatar } from '../People.tsx';
import { signOutEverywhere } from './Account.tsx';

/** The picture sent: this many pixels square, WebP (JPEG where the browser cannot write WebP). */
const SENT = 384;
/** The crop frame on screen. */
const FRAME = 224;

export function ProfileSheet({ api, profile, onSaved, onDone }: { api: RoomApi; profile: Profile; onSaved(p: Profile): void; onDone(): void }) {
  const [name, setName] = useState(profile.name);
  const [username, setUsername] = useState(profile.username ?? '');
  const [busy, setBusy] = useState<null | 'save' | 'picture'>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [picked, setPicked] = useState<ImageBitmap | null>(null);
  const file = useRef<HTMLInputElement>(null);

  const changed = name.trim() !== profile.name || cleanUsername(username) !== (profile.username ?? '');
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!changed) return onDone();
    setBusy('save');
    setProblem(null);
    const change: { name?: string; username?: string } = {};
    if (name.trim() !== profile.name) change.name = name.trim();
    if (cleanUsername(username) !== (profile.username ?? '')) change.username = cleanUsername(username);
    const answer = await api.setProfile(change);
    setBusy(null);
    if (!answer.ok) return setProblem(answer.reason);
    onSaved(answer.value.profile);
    onDone();
  };

  const choose = async (f: File | undefined) => {
    if (!f) return;
    setProblem(null);
    try {
      setPicked(await createImageBitmap(f));
    } catch {
      setProblem('That file is not a picture this browser can open.');
    }
  };
  const send = async (blob: Blob) => {
    setBusy('picture');
    const answer = await api.setAvatar(blob);
    setBusy(null);
    if (!answer.ok) return setProblem(answer.reason);
    picked?.close();
    setPicked(null);
    onSaved(answer.value.profile);
  };
  const remove = async () => {
    setBusy('picture');
    setProblem(null);
    const answer = await api.removeAvatar();
    setBusy(null);
    if (!answer.ok) return setProblem(answer.reason);
    onSaved(answer.value.profile);
  };

  if (picked) {
    return (
      <div className="profile">
        <Cropper image={picked} busy={busy === 'picture'} onUse={(b) => void send(b)} onCancel={() => (picked.close(), setPicked(null))} />
        {problem && <p className="people-problem" role="alert">{problem}</p>}
      </div>
    );
  }

  return (
    <form className="profile" onSubmit={(e) => void save(e)}>
      <div className="profile-picture">
        <Avatar id={profile.id} name={profile.name} size={64} />
        <div className="profile-picture-actions">
          <button type="button" className="text-button" disabled={busy !== null} onClick={() => file.current?.click()}>
            {profile.avatar ? 'Change picture' : 'Choose picture'}
          </button>
          {profile.avatar && (
            <button type="button" className="text-button" disabled={busy !== null} onClick={() => void remove()}>
              Remove
            </button>
          )}
        </div>
        <input ref={file} type="file" accept="image/*" hidden onChange={(e) => (void choose(e.target.files?.[0]), (e.target.value = ''))} />
      </div>
      <label className="people-label" htmlFor="profile-name">
        Name
      </label>
      <input id="profile-name" className="profile-input" value={name} maxLength={60} autoComplete="name" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
      <label className="people-label" htmlFor="profile-username">
        Username
      </label>
      <div className="profile-username">
        <span aria-hidden="true">@</span>
        <input id="profile-username" className="profile-input" value={username} maxLength={31} autoComplete="username" autoCapitalize="none" spellCheck={false} placeholder="none" onChange={(e) => setUsername(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
      </div>
      <p className="people-note">What @ tags you by. Without one, people tag you by your first name.</p>
      {problem && <p className="people-problem" role="alert">{problem}</p>}
      <div className="profile-buttons">
        <button type="button" className="text-button" onClick={onDone}>
          Cancel
        </button>
        <button type="submit" className="text-button" data-strong disabled={busy !== null || !name.trim()}>
          {busy === 'save' ? 'Saving' : 'Save'}
        </button>
      </div>
      <p className="people-note">
        Lost a laptop, or signed in somewhere you should not have?{' '}
        <button type="button" className="text-button" disabled={busy !== null} onClick={() => void signOutEverywhere(api)}>
          Sign out everywhere
        </button>
      </p>
    </form>
  );
}

/** A square frame over the picture: drag to move it, the slider to come closer. */
function Cropper({ image, busy, onUse, onCancel }: { image: ImageBitmap; busy: boolean; onUse(b: Blob): void; onCancel(): void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [zoom, setZoom] = useState(1);
  const [at, setAt] = useState({ x: 0, y: 0 });
  const drag = useRef<{ id: number; x: number; y: number; from: { x: number; y: number } } | null>(null);
  const crop = cropSquare(image.width, image.height, zoom, at.x, at.y);

  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    c.width = c.height = Math.round(FRAME * dpr);
    const ctx = c.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, crop.sx, crop.sy, crop.side, crop.side, 0, 0, c.width, c.height);
  }, [image, crop.sx, crop.sy, crop.side]);

  const down = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, from: at };
  };
  const move = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    // Dragging the picture right shows more of its left: the square moves the other way.
    const perPx = crop.side / FRAME;
    const roomX = image.width - crop.side;
    const roomY = image.height - crop.side;
    const nx = roomX > 0 ? d.from.x - ((e.clientX - d.x) * perPx * 2) / roomX : 0;
    const ny = roomY > 0 ? d.from.y - ((e.clientY - d.y) * perPx * 2) / roomY : 0;
    setAt({ x: Math.max(-1, Math.min(1, nx)), y: Math.max(-1, Math.min(1, ny)) });
  };
  const up = () => {
    drag.current = null;
  };

  const use = async () => {
    const out = document.createElement('canvas');
    out.width = out.height = Math.min(SENT, Math.round(crop.side));
    const ctx = out.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, crop.sx, crop.sy, crop.side, crop.side, 0, 0, out.width, out.height);
    const as = (type: string, quality: number) => new Promise<Blob | null>((r) => out.toBlob(r, type, quality));
    let blob = await as('image/webp', 0.86);
    // A browser that cannot write WebP gives a PNG instead: JPEG is smaller.
    if (!blob || blob.type !== 'image/webp') blob = await as('image/jpeg', 0.88);
    if (blob) onUse(blob);
  };

  return (
    <div className="cropper">
      <canvas
        ref={canvas}
        className="cropper-frame"
        style={{ width: FRAME, height: FRAME }}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onWheel={(e) => setZoom((z) => Math.max(1, Math.min(4, z * Math.exp(-e.deltaY / 400))))}
        aria-label="Drag to move the picture"
      />
      <label className="cropper-zoom">
        <span className="people-label">Closer</span>
        <input type="range" min={1} max={4} step={0.01} value={zoom} onChange={(e) => setZoom(Number(e.target.value))} />
      </label>
      <div className="profile-buttons">
        <button type="button" className="text-button" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button type="button" className="text-button" data-strong onClick={() => void use()} disabled={busy}>
          {busy ? 'Sending' : 'Use picture'}
        </button>
      </div>
    </div>
  );
}
