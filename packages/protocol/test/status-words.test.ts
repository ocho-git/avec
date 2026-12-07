// The chat's status line and the canvas chip say the same thing in the same words: the plugin's line, less the one
// thing to type and its "Avec · branch" start, is the shared words, for every state a linked or unlinked chat is in.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chatStatusLine, chatStatusWords, type ChatStatus } from '../src/status-words.ts';
// @ts-expect-error The plugin is plain JavaScript, shipped as it is.
import { statusLine } from '../../plugin/hooks/register.mjs';

const cases: ChatStatus[] = [
  { linked: true, waiting: 0, held: false, updating: false },
  { linked: true, waiting: 1, held: false, updating: false },
  { linked: true, waiting: 3, held: true, updating: true },
  { linked: true, waiting: 0, held: true, updating: false, firstBuildWaits: true },
  { linked: true, waiting: 2, held: false, updating: true, firstBuildWaits: true },
  { linked: false, waiting: 0, held: false, updating: false },
  { linked: false, otherChat: true, waiting: 0, held: false, updating: false },
];

test('the status line and the canvas chip use the same words', () => {
  for (const c of cases) {
    const line: string = statusLine({ project: true, connected: c.linked, otherChat: c.otherChat, status: { waiting: c.waiting, held: c.held, updating: c.updating, branch: 'feature/pay', firstBuildWaits: c.firstBuildWaits } });
    const bare = line.replace(/^Avec · (feature\/pay · )?/, '').replace(/ · type \/avec-[a-z]+/, '');
    assert.equal(bare, chatStatusWords(c).join(' · '), JSON.stringify(c));
  }
  assert.equal(chatStatusLine(chatStatusWords(cases[2]!)), 'Linked · paused · 3 comments waiting · screens updating');
});
