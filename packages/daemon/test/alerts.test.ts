// A system prompt over the app is found in the tree and answered; the app's own alerts and screens are left alone.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ElementRegion } from '@avec/protocol';
import { systemAlert } from '../src/capture/alerts.ts';

const at = (x: number, y: number) => ({ x, y, width: 140, height: 48 });

test('the notification prompt is found, and Allow is the answer', () => {
  // As the tree read it on an iPhone 18 Pro running iOS 27, with Zwaailicht asking.
  const tree: ElementRegion[] = [
    { kind: 'StaticText', label: '“Zwaailicht” Would Like to Send You Notifications', frame: { x: 71, y: 366, width: 260, height: 42 } },
    { kind: 'StaticText', label: 'Notifications may include alerts, sounds, and icon badges. These can be configured in Settings.', frame: { x: 71, y: 415, width: 260, height: 58 } },
    { kind: 'Button', label: 'Don’t Allow', frame: at(57, 494) },
    { kind: 'Button', label: 'Allow', frame: at(205, 494) },
  ];
  const alert = systemAlert(tree);
  assert.equal(alert?.answer.label, 'Allow');
  assert.match(alert!.title, /Notifications/);
});

test('the location prompt is answered with Allow While Using App', () => {
  const alert = systemAlert([
    { kind: 'StaticText', label: 'Allow “Zwaailicht” to use your location?', frame: at(70, 300) },
    { kind: 'Button', label: 'Allow Once', frame: at(70, 400) },
    { kind: 'Button', label: 'Allow While Using App', frame: at(70, 450) },
    { kind: 'Button', label: 'Don’t Allow', frame: at(70, 500) },
  ]);
  assert.equal(alert?.answer.label, 'Allow While Using App');
});

test('an app’s own alert or a screen with an OK button is not taken for a system prompt', () => {
  assert.equal(systemAlert([
    { kind: 'StaticText', label: 'Delete this place?', frame: at(70, 300) },
    { kind: 'Button', label: 'OK', frame: at(70, 400) },
  ]), undefined);
  assert.equal(systemAlert([{ kind: 'StaticText', label: 'Incidents near you', frame: at(0, 0) }, { kind: 'Button', label: 'Allow', frame: at(0, 50) }]), undefined);
});
