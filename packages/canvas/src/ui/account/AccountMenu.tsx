// Who you are signed in as, everywhere it is said: the name (with its picture) as one quiet button, and under it a
// small menu with the name, the email Firebase checked, Sign out, and Sign out everywhere behind a confirm (it ends
// this person's sessions on every other browser too).
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { RoomApi } from '../../auth/api.ts';
import { accountLabel } from '../../model/person-line.ts';
import { Clipped } from '../Clipped.tsx';
import { Menu } from '../Menu.tsx';
import { Avatar } from '../People.tsx';
import { ChevronDown } from '../icons.tsx';
import { signOut, signOutEverywhere } from './Account.tsx';

export interface AccountMenuProps {
  api: RoomApi;
  person: { id: string; name: string };
  email?: string | undefined;
  /** The picture's size; 0 for none. */
  face?: number;
  /** What the button shows besides the picture; the name by default. */
  children?: ReactNode;
  /** Which edge the menu lines up with: the button's start (in a panel) or its end (at the page's top right). */
  align?: 'start' | 'end';
  className?: string;
}

export function AccountMenu({ api, person, email, face = 24, children, align = 'end', className }: AccountMenuProps) {
  return (
    <Menu
      wrapClass={`account-menu-wrap${className ? ` ${className}` : ''}`}
      buttonClass="account-menu-button"
      buttonLabel={children ? undefined : accountLabel(person.name, email)}
      label={accountLabel(person.name, email)}
      menuClass={`thread-menu account-menu${align === 'start' ? ' account-menu-start' : ''}`}
      button={
        <>
          {face > 0 && <Avatar id={person.id} name={person.name} size={face} />}
          {children ?? <span className="account-menu-name">{person.name}</span>}
          <ChevronDown />
        </>
      }
    >
      {() => <AccountMenuBody api={api} person={person} email={email} />}
    </Menu>
  );
}

function AccountMenuBody({ api, person, email }: { api: RoomApi; person: { id: string; name: string }; email?: string | undefined }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  // Into the confirm and back out of it, the keyboard stays inside the menu: on its first item.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    body.current?.querySelector<HTMLElement>('[role^="menuitem"]')?.focus({ preventScroll: true });
  }, [asking]);
  const run = (what: () => Promise<void>) => { setBusy(true); void what().finally(() => setBusy(false)); };
  return (
    <div ref={body} className="account-menu-body" role="none">
      <div className="account-menu-head" role="none">
        <span className="account-menu-who">{person.name}</span>
        {email && <Clipped text={email} className="account-menu-email" />}
      </div>
      <div className="account-menu-line" role="separator" />
      {asking ? (
        <>
          <p className="account-menu-ask" role="none">Sign out on every browser and device, this one too?</p>
          <button type="button" role="menuitem" className="thread-menu-row" disabled={busy} onClick={() => setAsking(false)}>
            Cancel
          </button>
          <button type="button" role="menuitem" className="thread-menu-row account-menu-danger" disabled={busy} onClick={() => run(() => signOutEverywhere(api))}>
            {busy ? 'Signing out' : 'Sign out everywhere'}
          </button>
        </>
      ) : (
        <>
          <button type="button" role="menuitem" className="thread-menu-row" disabled={busy} onClick={() => run(() => signOut(api))}>
            {busy ? 'Signing out' : 'Sign out'}
          </button>
          <button type="button" role="menuitem" className="thread-menu-row account-menu-quiet" disabled={busy} onClick={() => setAsking(true)}>
            Sign out everywhere…
          </button>
        </>
      )}
    </div>
  );
}
