// The people directory as the page shares it, and a person's picture: their own if they chose one, else their
// initials in their colour.
import { createContext, useContext, useState, type CSSProperties } from 'react';
import { avatarUrl, type Directory } from '../model/people.ts';
import { colourFor, initials } from '../model/presence.ts';

export const PeopleDirectory = createContext<Directory>(new Map());

export function useDirectory(): Directory {
  return useContext(PeopleDirectory);
}

/**
 * What goes inside a round face: the picture filling it, or initials. For containers that already are the round,
 * coloured face (the bar, the huddle bubble).
 */
export function FaceFill({ id, name, initialsClass }: { id: string; name: string; initialsClass?: string }) {
  const shown = useDirectory().get(id);
  const [broken, setBroken] = useState<string | null>(null);
  const key = shown?.avatar;
  // A full address: the floating strip outside the tab is a document of its own.
  if (key && broken !== key) return <img className="face-img" src={new URL(avatarUrl(key), location.href).href} alt="" draggable={false} onError={() => setBroken(key)} />;
  const text = initials(shown?.name || name);
  return initialsClass ? <span className={initialsClass}>{text}</span> : <>{text}</>;
}

/** A small round picture beside a name (people, comments, notices, the @ list). */
export function Avatar({ id, name, size = 20 }: { id: string; name: string; size?: number }) {
  return (
    <span className="avatar" style={{ '--c': colourFor(id), '--s': `${size}px` } as CSSProperties} aria-hidden="true">
      <FaceFill id={id} name={name} />
    </span>
  );
}
