// Shared by both providers so typing, dictation and spacing stay identical.
import type { FormEvent } from 'react';
import { MicIcon, ReturnIcon } from './icons.tsx';
import type { useDictation } from './dictation.ts';

export function ChatComposer({ name, text, onChange, busy, disabled = false, maxLength = 3900, dictation, onSubmit }: {
  name: string; text: string; onChange(text: string): void; busy: boolean; disabled?: boolean; maxLength?: number;
  dictation: ReturnType<typeof useDictation>; onSubmit(event: FormEvent): void | Promise<void>;
}) {
  return <>
    <form className="talk-composer" data-listening={dictation.listening || undefined} onSubmit={(e) => void onSubmit(e)} onClick={(e) => (e.currentTarget.querySelector('textarea') as HTMLTextAreaElement | null)?.focus()}>
      <div className="talk-field">
        {/* Words still being heard show after the text, grey and slanted, until they settle into it. */}
        <div className="talk-mirror" aria-hidden="true">
          <span>{text}</span>
          {dictation.interim && <i>{`${text && !/\s$/.test(text) ? ' ' : ''}${dictation.interim}`}</i>}
          {'\u200b'}
        </div>
        <textarea
          className="talk-input"
          rows={1}
          aria-label={`Reply to ${name}`}
          disabled={disabled}
          maxLength={maxLength}
          placeholder={dictation.listening ? '' : `Reply to ${name}…`}
          value={text}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) void onSubmit(e);
          }}
        />
      </div>
      <button type="submit" className="talk-icon" disabled={disabled || busy || !text.trim()} aria-label="Send" title="Send  ↩">
        <ReturnIcon />
      </button>
      {dictation.supported && (
        <button
          type="button"
          className="talk-icon talk-mic"
          disabled={disabled}
          aria-pressed={dictation.listening}
          aria-label={dictation.listening ? 'Stop listening' : 'Speak'}
          title={dictation.listening ? 'Stop listening' : 'Speak'}
          onClick={(e) => {
            e.stopPropagation();
            if (dictation.listening) dictation.stop();
            else dictation.start();
          }}
        >
          <MicIcon />
        </button>
      )}
    </form>
    {dictation.listening && (
      <div className="talk-meter" aria-hidden="true">
        {dictation.levels.map((l, i) => (
          <i key={i} style={{ height: `${Math.max(2, Math.round(l * 14))}px` }} />
        ))}
      </div>
    )}
  </>;
}
