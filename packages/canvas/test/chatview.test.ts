import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ChatItem } from '@avec/protocol';
import { chatBlocks, inline, paragraphs, stillPending } from '../src/model/chatview.ts';

const item = (id: string, kind: ChatItem['kind'], text: string, who?: string): ChatItem => ({ id, at: 1, kind, text, ...(who ? { who } : {}) });

test('blocks: people by name, the agent, and its actions in a row grouped', () => {
  const blocks = chatBlocks([
    item('1', 'owner', 'bigger title'),
    item('2', 'agent', 'On it.'),
    item('3', 'tool', 'Read A.swift'),
    item('4', 'tool', 'Edited A.swift'),
    item('5', 'agent', 'Done.'),
    item('6', 'comment', '@claude also blue', 'Anna'),
    item('7', 'tool', 'Read B.swift'),
  ], 'Jip');
  assert.equal((chatBlocks([item('9', 'comment', 'hi', 'Anna')], 'You', 'Anna')[0] as { who: string }).who, 'You', 'what I wrote reads as mine');
  assert.deepEqual(blocks.map((b) => (b.kind === 'tools' ? `tools:${b.lines.length}` : b.kind === 'person' ? `${b.who}:${b.text}` : `agent:${b.text}`)), ['Jip:bigger title', 'agent:On it.', 'tools:2', 'agent:Done.', 'Anna:@claude also blue', 'tools:1']);
});

test('sent from here: pending until the conversation shows it, once per copy', () => {
  const items = [item('1', 'comment', '@claude make it blue', 'Jip')];
  assert.deepEqual(stillPending(['@claude make it blue', '@claude make it blue', '@claude bigger'], items), ['@claude make it blue', '@claude bigger']);
});

test('a little formatting, nothing else', () => {
  assert.deepEqual(inline('Edit `Pill.swift` **now** <b>x</b>'), [
    { t: 'text', s: 'Edit ' }, { t: 'code', s: 'Pill.swift' }, { t: 'text', s: ' ' }, { t: 'bold', s: 'now' }, { t: 'text', s: ' <b>x</b>' },
  ]);
  assert.deepEqual(paragraphs('one\n\n two \n\n\n'), ['one', 'two']);
});
