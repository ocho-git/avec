import type { Ping } from '@avec/protocol';
import { agentName } from '../model/threads.ts';
import { pingWords } from '../model/pings.ts';
import { timeAgo } from '../model/time.ts';
import { CloseIcon } from './icons.tsx';
import { Avatar, useDirectory } from './People.tsx';
import { nameNow, type Directory } from '../model/people.ts';

interface NoticesPanelProps {
  /** Everything for me, newest first, and whether I have looked since. */
  pings: readonly { ping: Ping; seen: boolean }[];
  now: number;
  onOpen(threadId: string): void;
  onClose(): void;
}

const fromName = (p: Ping, dir: Directory) => (p.from.kind === 'person' ? nameNow(dir, p.from.id, p.from.name) : p.from.kind === 'agent' ? agentName(p.from.agent) : 'Avec');

/**
 * What needs my attention, in one place: someone tagged me, an agent replied where I wrote, someone waits for me
 * to allow their request (what M3 called "Waiting on you"). New first; a row opens its thread, which marks it seen.
 */
export function NoticesPanel({ pings, now, onOpen, onClose }: NoticesPanelProps) {
  const dir = useDirectory();
  const fresh = pings.filter((p) => !p.seen);
  const earlier = pings.filter((p) => p.seen).slice(0, 20);
  const row = ({ ping, seen }: { ping: Ping; seen: boolean }) => (
    <li key={`${ping.kind}:${ping.commentId}`}>
      <button type="button" className="inbox-row" data-new={!seen || undefined} onClick={() => onOpen(ping.threadId)}>
        <span className="inbox-top">
          <span className="inbox-author">
            {ping.from.kind === 'person' && <Avatar id={ping.from.id} name={ping.from.name} size={18} />}
            {fromName(ping, dir)} <span className="notice-words">{pingWords(ping.kind)}</span>
          </span>
          <span className="inbox-time">{timeAgo(ping.at, now)}</span>
        </span>
        <span className="inbox-text">{ping.text.split('\n')[0]}</span>
      </button>
    </li>
  );
  return (
    <aside className="dock dock-right" aria-label="Notifications">
      <header className="dock-head">
        <h2>For you</h2>
        <button type="button" className="icon-button" onClick={onClose} aria-label="Close">
          <CloseIcon />
        </button>
      </header>
      <div className="dock-body">
        {pings.length === 0 && <p className="dock-empty">Nothing for you yet. When someone tags you, an agent replies where you wrote, or someone asks to use your Mac’s agent, it shows here.</p>}
        {fresh.length > 0 && (
          <section>
            <h3>New</h3>
            <ul className="inbox">{fresh.map(row)}</ul>
          </section>
        )}
        {earlier.length > 0 && (
          <section>
            <h3>Seen</h3>
            <ul className="inbox">{earlier.map(row)}</ul>
          </section>
        )}
      </div>
    </aside>
  );
}
