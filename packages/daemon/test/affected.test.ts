import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ChangedFile, ScreenMap } from '@avec/protocol';
import { affectedBy, narrow } from '../src/capture/affected.ts';

const map: ScreenMap = {
  version: 1, app: { name: 'App' },
  screens: [
    { id: 'NearbySheet', title: 'Nearby', source: 'ios/App/Views/NearbySheet.swift', states: [{ id: 'list', title: 'List' }] },
    { id: 'Menu', title: 'Menu', source: 'ios/App/Views/NearbySheet.swift', states: [{ id: 'default', title: 'Default' }] },
    { id: 'IncidentDetail', title: 'Incident', source: 'ios/App/Views/IncidentDetail.swift', states: [{ id: 'live', title: 'Live' }] },
    { id: 'Siren', title: 'Siren', source: 'ios/App/Views/ExtraViews.swift', states: [{ id: 'matches', title: 'Matches' }] },
  ],
  transitions: [],
  flows: [
    { id: 'open-incident', title: 'Open an incident', steps: [{ screen: 'NearbySheet' }, { screen: 'IncidentDetail', tap: 'NearbySheet.incidentRow.*' }] },
    { id: 'siren', title: 'Siren check', steps: [{ screen: 'NearbySheet' }, { screen: 'Menu', tap: 'NearbySheet.menuButton' }, { screen: 'Siren', tap: 'Menu.sirenTile' }] },
  ],
};
const changed = (...paths: string[]): ChangedFile[] => paths.map((path) => ({ path, status: 'M', source: 'tool' }));

test('a change to one screen file retakes that screen and the flows through it', () => {
  const affected = affectedBy(map, changed('ios/App/Views/IncidentDetail.swift'));
  assert.equal(affected.all, false);
  assert.deepEqual([...affected.screens], ['IncidentDetail']);
  const part = narrow(map, affected);
  assert.deepEqual(part.screens.map((s) => s.id), ['IncidentDetail']);
  assert.deepEqual(part.flows.map((f) => f.id), ['open-incident']);
});

test('a file that holds two screens retakes both', () => {
  assert.deepEqual([...affectedBy(map, changed('ios/App/Views/NearbySheet.swift')).screens].sort(), ['Menu', 'NearbySheet']);
});

test('a shared file retakes everything', () => {
  const affected = affectedBy(map, changed('ios/App/Views/IncidentDetail.swift', 'ios/App/Design/Theme.swift'));
  assert.equal(affected.all, true);
  assert.equal(narrow(map, affected), map);
});

test('notes and the map itself retake nothing', () => {
  const affected = affectedBy(map, changed('README.md', '.avec/map.json', 'docs/plan.md'));
  assert.equal(affected.all, false);
  assert.equal(affected.screens.size, 0);
  assert.deepEqual(narrow(map, affected).flows, []);
});
