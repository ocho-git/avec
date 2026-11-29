import type { Media } from '@avec/protocol';
import { timeAgo } from '../model/time.ts';
import { CloseIcon, TrashIcon } from './icons.tsx';
import { actorName } from '../model/people.ts';
import { useDirectory } from './People.tsx';

/** A picture someone added: who, when, how large, and a way to take it off the canvas. */
export function MediaPanel({ media, now, onDelete, onClose }: { media: Media; now: number; onDelete?: (() => void) | undefined; onClose(): void }) {
  const dir = useDirectory();
  return (
    <aside className="panel" aria-label="Picture">
      <header className="panel-head">
        <div className="panel-title">
          <h2>Picture</h2>
          <p className="panel-sub">
            {actorName(media.author, dir)} · {timeAgo(media.createdAt, now)}
          </p>
        </div>
        {onDelete && (
          <button type="button" className="text-button" onClick={onDelete} title="Delete  ⌫">
            <TrashIcon />
            Delete
          </button>
        )}
        <button type="button" className="icon-button" onClick={onClose} aria-label="Close">
          <CloseIcon />
        </button>
      </header>
      <dl>
        <dt>Size</dt>
        <dd>
          <code>
            {media.image.width} × {media.image.height} px
          </code>
        </dd>
        <dt>In</dt>
        <dd>{media.place.view === 'flows' ? 'Flows' : media.place.view === 'grid' ? 'Grid' : media.place.view} only</dd>
      </dl>
    </aside>
  );
}
