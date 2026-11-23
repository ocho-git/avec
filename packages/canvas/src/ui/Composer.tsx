import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { parseMentions, taggedAgents, type AgentKind } from '@avec/protocol';
import { agentApp, agentName } from '../model/threads.ts';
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
}

const drafts = new Map<string, string>();

/** One field and a send button. A quiet line under it says who will read it. */
export function Composer({ placeholder, agent, onSend, autoFocus, action, draftKey, agentGets, laneId }: ComposerProps) {
  const listening = useListening();
  const [text, setText] = useState(() => drafts.get(draftKey) ?? '');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    setText(drafts.get(draftKey) ?? '');
    setError(null);
  }, [draftKey]);

  useEffect(() => {
    // A finger on a phone opens the keyboard only when asked; on a wide page, start typing at once.
    if (autoFocus && matchMedia('(pointer: fine)').matches) field.current?.focus({ preventScroll: true });
  }, [autoFocus, draftKey]);

  // The field grows with what is written, up to a point.
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(160, el.scrollHeight)}px`;
  }, [text]);

  const tagged = taggedAgents(parseMentions(text));
  if (agentGets && !tagged.includes(agentGets)) tagged.unshift(agentGets);
  const trimmed = text.trim();
  const unheard = tagged.length > 0 && laneId !== undefined && listening.absent(laneId);
  // Before sending, the truth: the Mac's owner is asked first, or its Mac is offline.
  const askedFirst = tagged.length > 0 && laneId !== undefined ? listening.askedFirst(laneId) : null;
  const offline = tagged.length > 0 && laneId !== undefined ? listening.macOffline(laneId) : null;
  const hint = askedFirst
    ? `${askedFirst} will be asked first.`
    : offline
    ? `${tagged.map(agentName).join(' and ')} will get this once ${offline}’s Mac is online.`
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
          }}
          onKeyDown={(e) => {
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
        <button type="submit" className="composer-send" disabled={!trimmed || sending} aria-label={action ?? 'Send'} title={action ?? 'Send'}>
          {action ? <span>{action}</span> : <SendIcon />}
        </button>
      </div>
      <p className="composer-hint" data-agent={tagged.length > 0 || undefined} role={error ? 'alert' : undefined}>
        {error ?? (sending ? 'Sending' : trimmed ? hint : ' ')}
      </p>
    </form>
  );
}
