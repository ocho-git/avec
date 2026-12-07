// A system prompt over the app is found by its structure, in any language, and answered as the map says; the app's
// own alerts and screens are left alone.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ElementRegion } from '@avec/protocol';
import { promptAnswers, systemAlert, systemInFront } from '../src/capture/alerts.ts';

const button = (label: string, x: number, y: number, width = 140): ElementRegion => ({ kind: 'Button', label, frame: { x, y, width, height: 48 } });
const text = (label: string, y: number): ElementRegion => ({ kind: 'StaticText', label, frame: { x: 71, y, width: 260, height: 42 } });

// As the tree read them on an iPhone 18 Pro running iOS 27, with Zwaailicht asking: the root had no name.
const notifications = [text('“Zwaailicht” Would Like to Send You Notifications', 366), button('Don’t Allow', 57, 494), button('Allow', 205, 494)];
const location = [text('Allow “Zwaailicht” to use your location?', 330), button('Allow Once', 57, 418, 288), button('Allow While Using App', 57, 474, 288), button('Don’t Allow', 57, 530, 288)];

test('the notification prompt: side by side, yes on the right; no on the left when the map says no', () => {
  assert.equal(systemAlert(notifications, true)?.answer.label, 'Allow');
  assert.equal(systemAlert(notifications, true, promptAnswers(['notifications']).shapes)?.answer.label, 'Don’t Allow');
  assert.equal(systemAlert(notifications, true)?.shape, 'side by side');
});

test('the location prompt: stacked, the yes for using the app just above the no', () => {
  assert.equal(systemAlert(location, true)?.answer.label, 'Allow While Using App');
});

test('the same prompts in another language are found and answered the same way', () => {
  const dutch = [text('“Zwaailicht” wil je berichten sturen', 366), button('Sta niet toe', 57, 494), button('Sta toe', 205, 494)];
  assert.equal(systemAlert(dutch, true)?.answer.label, 'Sta toe');
  const tracking = [text('Mag „Zwaailicht" je activiteit volgen?', 330), button('Vraag app om niet te volgen', 57, 418, 288), button('Sta toe', 57, 474, 288)];
  assert.equal(systemAlert(tracking, true)?.answer.label, 'Sta toe', 'two stacked: yes below');
  assert.equal(systemAlert(tracking, true, promptAnswers(['tracking']).shapes)?.answer.label, 'Vraag app om niet te volgen');
});

test('an app’s own alert, or any screen of the app, is not a system prompt: the root has the app’s name', () => {
  assert.equal(systemAlert(notifications, false), undefined, 'the same buttons in the app itself');
  assert.equal(systemAlert([text('Incidents near you', 0), { ...button('Menu', 0, 50), identifier: 'Home.menuButton' }, button('Allow', 0, 100)], true), undefined, 'something of ours on it');
  assert.equal(systemAlert([text('Loading', 300)], true), undefined, 'no buttons');
});

test('what simctl can set is refused before launch; the rest is said by shape', () => {
  assert.deepEqual(promptAnswers(['location', 'notifications', 'camera; rm -rf']), { revoke: ['location'], shapes: new Set(['side by side']) });
  assert.deepEqual(promptAnswers(), { revoke: [], shapes: new Set() });
});

test('iOS\'s own process in front (SpringBoard while a prompt is up), not the app\'s', () => {
  assert.equal(systemInFront('com.apple.springboard'), true, 'measured with the location prompt up');
  assert.equal(systemInFront('com.ocho.zwaailicht'), false, 'measured once it was answered');
  assert.equal(systemInFront(undefined), false, 'not known: not tapped');
  assert.equal(systemInFront('com.apple.Maps', 'com.apple.Maps'), false, 'an app of Apple\'s own under test is the app');
});
