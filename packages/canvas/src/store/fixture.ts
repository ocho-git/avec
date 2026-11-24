import { parseMentions, type Actor, type LogEntry, type Op } from '@avec/protocol';
import type { LogSource, ProposeResult, UploadResult } from './source.ts';
import { repeatFrames } from './stress.ts';

const ME: Actor = { kind: 'person', id: 'p_local', name: 'You' };

/**
 * The fixture log, served by the dev server next to its images; or the demo on the front page (`/demo/log.json`).
 * `frames` repeats the stills until there are that many, for checking speed.
 * Proposals are appended in the page itself, the way the daemon would (author, time and tags set here),
 * so comments can be tried without a daemon. They are gone on reload.
 */
export function fixtureSource(options: { url?: string; imageBase?: string; frames?: number; changed?: boolean } = {}): LogSource {
  const url = options.url ?? '/fixture/log.json';
  return {
    name: 'fixture',
    imageBase: options.imageBase ?? '',
    start(sink) {
      const abort = new AbortController();
      sink.status('connecting');
      fetch(url, { signal: abort.signal })
        .then((response) => (response.ok ? (response.json() as Promise<LogEntry[]>) : Promise.reject(new Error(String(response.status)))))
        .then((entries) => {
          const all = options.frames ? repeatFrames(entries, options.frames, options.changed) : entries;
          sink.entries(all);
          sink.status('ready');
        })
        .catch(() => {
          if (!abort.signal.aborted) sink.status('failed');
        });
      return {
        stop: () => abort.abort(),
        upload: (): Promise<UploadResult> => Promise.resolve({ ok: false, reason: 'Pictures need the daemon: the sample canvas has nowhere to keep them.' }),
        propose(op: Op): Promise<ProposeResult> {
          const now = Date.now();
          let admitted: Op = op;
          if (op.type === 'thread.opened') {
            admitted = { ...op, thread: { ...op.thread, createdAt: now }, comment: { ...op.comment, author: ME, mentions: parseMentions(op.comment.text), createdAt: now } };
          } else if (op.type === 'comment.added') {
            admitted = { ...op, comment: { ...op.comment, author: ME, mentions: parseMentions(op.comment.text), createdAt: now } };
          }
          const seq = sink.seq() + 1;
          sink.entries([{ seq, at: now, actor: ME, op: admitted }]);
          return Promise.resolve({ ok: true, seq });
        },
      };
    },
  };
}
