import assert from 'node:assert/strict';
import { test } from 'node:test';
import { frameMatches, linkHash, parseLink } from '../src/model/link.ts';
import { frame } from './helpers.ts';

test('a link to a screen reads plainly, and reads back the same', () => {
  const link = { kind: 'screen' as const, laneId: 'lane_ef17', subject: { screenId: 'IncidentDetail', stateId: 'live' } };
  assert.equal(linkHash(link), '#lane=lane_ef17&screen=IncidentDetail&state=live');
  assert.deepEqual(parseLink(linkHash(link)), link);
});

test('a flow step says its flow and its step, counted from 1; an older version says which', () => {
  const link = { kind: 'screen' as const, laneId: 'l', subject: { screenId: 'Menu', stateId: 'default', flowId: 'toggle-filter', stepIndex: 1 }, version: 4 };
  assert.equal(linkHash(link), '#lane=l&screen=Menu&state=default&flow=toggle-filter&step=2&v=4');
  assert.deepEqual(parseLink(linkHash(link)), link);
});

test('a link to a thread', () => {
  const link = { kind: 'thread' as const, laneId: 'l', threadId: 'th_9281eca6' };
  assert.equal(linkHash(link), '#lane=l&thread=th_9281eca6');
  assert.deepEqual(parseLink('#lane=l&thread=th_9281eca6'), link);
});

test('names with spaces or slashes survive; nothing machine-specific is added', () => {
  const link = { kind: 'screen' as const, subject: { screenId: 'Zwaailicht/Views/Menu', stateId: 'two words' } };
  const hash = linkHash(link);
  assert.equal(hash, '#screen=Zwaailicht/Views/Menu&state=two%20words');
  assert.deepEqual(parseLink(hash), link);
});

test('what is not a link of ours reads as none', () => {
  assert.equal(parseLink(''), null);
  assert.equal(parseLink('#'), null);
  assert.equal(parseLink('#section-2'), null);
  assert.equal(parseLink('#state=live'), null, 'a screen is needed');
  assert.equal(parseLink('#screen=%E0%A4%A'), null, 'broken escapes');
  assert.deepEqual(parseLink('#screen=Menu&v=abc'), { kind: 'screen', subject: { screenId: 'Menu' } }, 'a bad version is left out');
});

test('a still matches a link by screen, state and flow step', () => {
  const preview = frame('p', { screenId: 'Menu', stateId: 'default' });
  const step = frame('s', { screenId: 'Menu', stateId: 'default', flowId: 'f', stepIndex: 1 });
  assert.ok(frameMatches({ screenId: 'Menu', stateId: 'default' }, preview));
  assert.ok(!frameMatches({ screenId: 'Menu', stateId: 'default' }, step));
  assert.ok(frameMatches({ screenId: 'Menu', stateId: 'default', flowId: 'f', stepIndex: 1 }, step));
  assert.ok(!frameMatches({ screenId: 'Menu', stateId: 'default', flowId: 'f', stepIndex: 0 }, step));
});
