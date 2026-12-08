import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Avatar, useDirectory } from './People.tsx';
import { nameNow } from '../model/people.ts';
import { parseMentions, taggedAgents, type AgentKind } from '@avec/protocol';
import { agentApp, agentName } from '../model/threads.ts';
import { insertMention, mentionAt, mentionOptions, type MentionOption } from '../model/pings.ts';
import { useListening } from './listening.ts';
import { SendIcon } from './icons.tsx';

interface ComposerProps {
  placeholder: string;
  /** The agent of this lane, for the hint. */
  agent: AgentKind | undefined;
  /** Sends the text. Resolves with a reason when it was refused. */
  onSend(text: string): Promise<string | null>;
  autoFocus?: boolean;
  /** Words on the button for a send that does more than send, such as reopening. */
  action?: string;
  /** Kept per target, so a half-written comment survives looking elsewhere. */
  draftKey: string;
  /** The agent gets this even without a tag: a note that reopens a thread it answered. */
  agentGets?: AgentKind | undefined;
  /** The lane it goes to, to say when nobody there is listening. */
  laneId?: string | undefined;
  /** What the field starts with when nothing is drafted: a request repeated from another thread, to read and change. */
  initial?: string;
  /** Text someone else wrote, to be read before sending: the field grows to most of the window, and says what is below. */
  tall?: boolean;
  /** The line under the field takes no room until it has something to say (the thread panel's foot keeps its own padding). */
  quietHint?: boolean;
}

const drafts = new Map<string, string>();

/** One field and a send button. A quiet line under it says who will read it. */
export function Composer({ placeholder, agent, onSend, autoFocus, action, draftKey: rawDraftKey, agentGets, laneId, initial = '', tall = false, quietHint = false }: ComposerProps) {
  const dir = useDirectory();
  const listening = useListening();
  const draftKey = `${laneId ?? ''}:${rawDraftKey}`;
  const [text, setText] = useState(() => drafts.get(draftKey) ?? initial);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  // Typing @: the people on the canvas and the agent, to pick from.
  const [mention, setMention] = useState<{ start: number; query: string } | null>(null);
  const [pick, setPick] = useState(0);

  useEffect(() => {
    setText(drafts.get(draftKey) ?? initial);
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey]);

  useEffect(() => {
    // A finger on a phone opens the keyboard only when asked; on a wide page, start typing at once.
    if (autoFocus && matchMedia('(pointer: fine)').matches) field.current?.focus({ preventScroll: true });
  }, [autoFocus, draftKey]);

  // The field grows with what is written, up to a point.
  const [below, setBelow] = useState(0);
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = 'auto';
    const most = tall ? Math.max(160, Math.round(window.innerHeight * 0.6)) : 160;
    el.style.height = `${Math.min(most, el.scrollHeight)}px`;
    // What does not fit, in lines, so nothing someone else wrote is out of sight unsaid.
    const line = parseFloat(getComputedStyle(el).lineHeight) || 20;
    setBelow(tall ? Math.ceil(Math.max(0, el.scrollHeight - el.scrollTop - el.clientHeight - 1) / line) : 0);
  }, [text, tall]);

  const tagged = taggedAgents(parseMentions(text));
  if (agentGets && !tagged.includes(agentGets)) tagged.unshift(agentGets);
  const trimmed = text.trim();
  const unheard = tagged.length > 0 && laneId !== undefined && listening.absent(laneId);
  // Before sending, the truth: the Mac's owner is asked first, or its Mac is offline.
  const askedFirst = tagged.length > 0 && laneId !== undefined ? listening.askedFirst(laneId) : null;
  const offline = tagged.length > 0 && laneId !== undefined ? listening.macOffline(laneId) : null;
  const desktop = laneId && tagged.length === 1 && tagged[0] === 'codex' ? listening.desktop?.(laneId) : undefined;
  const hint = askedFirst
    ? `${askedFirst} will be asked first.`
    : offline
    ? `${tagged.map(agentName).join(' and ')} will get this once ${offline}’s Mac is online.`
    : desktop
    ? 'This goes to your linked Codex app chat.'
    : unheard
    ? `${tagged.map(agentName).join(' and ')} will get this once ${agentApp(tagged[0]!)} is open in ${listening.folder(laneId!)}.`
    : tagged.length
    ? `${tagged.map(agentName).join(' and ')} will get this.`
    : `A note for people.${agent ? ` Add @${agent} to ask ${agentName(agent)}.` : ''}`;

  const send = async () => {
    if (!trimmed || sending) return;
    setSending(true);
    setError(null);
    const refused = await onSend(trimmed);
    setSending(false);
    if (refused) {
      setError(refused);
      return;
    }
    drafts.delete(draftKey);
    setText('');
  };

  const options: MentionOption[] = mention ? mentionOptions(mention.query, listening.people, listening.viewer.me, agent ? [agent] : ['claude']) : [];
  const findMention = (el: HTMLTextAreaElement) => {
    const found = mentionAt(el.value, el.selectionStart ?? el.value.length);
    setMention(found);
    setPick(0);
  };
  const choose = (option: MentionOption) => {
    if (!mention) return;
    const next = insertMention(text, mention, option.handle);
    setText(next.text);
    drafts.set(draftKey, next.text);
    setMention(null);
    requestAnimationFrame(() => {
      field.current?.focus();
      field.current?.setSelectionRange(next.caret, next.caret);
    });
  };

  return (
    <form
      className="composer"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <div className="composer-field">
        <textarea
          ref={field}
          rows={1}
          value={text}
          placeholder={placeholder}
          aria-label={placeholder}
          maxLength={4000}
          onChange={(e) => {
            setText(e.target.value);
            drafts.set(draftKey, e.target.value);
            findMention(e.target);
          }}
          onClick={(e) => findMention(e.currentTarget)}
          onScroll={tall ? (e) => { const el = e.currentTarget; const line = parseFloat(getComputedStyle(el).lineHeight) || 20; setBelow(Math.ceil(Math.max(0, el.scrollHeight - el.scrollTop - el.clientHeight - 1) / line)); } : undefined}
          onBlur={() => setTimeout(() => setMention(null), 120)}
          onKeyDown={(e) => {
            if (options.length > 0) {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                e.stopPropagation();
                setPick((p) => (p + (e.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length);
                return;
              }
              if (e.key === 'Enter' || e.key === 'Tab') {
                e.preventDefault();
                e.stopPropagation();
                choose(options[Math.min(pick, options.length - 1)]!);
                return;
              }
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                setMention(null);
                return;
              }
            }
            // Escape leaves the field and closes the panel; everything else stays in the field.
            if (e.key === 'Escape') {
              e.currentTarget.blur();
              return;
            }
            e.stopPropagation();
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey || !e.shiftKey) && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
        />
        {options.length > 0 && (
          <ul className="mention-list" role="listbox" aria-label="Tag someone">
            {options.map((o, i) => (
              <li key={o.handle} role="option" aria-selected={i === pick}>
                <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => choose(o)} onMouseEnter={() => setPick(i)}>
                  <span className="mention-name">
                    {o.id ? <Avatar id={o.id} name={o.label} size={18} /> : null}
                    {o.id ? nameNow(dir, o.id, o.label) : o.label}
                  </span>
                  <span className="mention-handle">@{o.handle}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <button type="submit" className="composer-send" disabled={!trimmed || sending} aria-label={action ?? 'Send'} title={action ?? 'Send'}>
          {action ? <span>{action}</span> : <SendIcon />}
        </button>
      </div>
      {below > 0 && <p className="composer-below">{below === 1 ? '1 more line below' : `${below} more lines below`}</p>}
      {(!quietHint || error || sending || trimmed) && (
        <p className="composer-hint" data-agent={tagged.length > 0 || undefined} role={error ? 'alert' : undefined}>
          {error ?? (sending ? 'Sending' : trimmed ? hint : ' ')}
        </p>
      )}
    </form>
  );
}
