import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fingerprint, isOurs, regionsFrom, type AxNode } from '../src/capture/regions.ts';

const node = (type: string, label: string | null, id: string | null, x: number, y: number, width: number, height: number): AxNode => ({ type, AXLabel: label, AXUniqueId: id, AXValue: null, frame: { x, y, width, height }, children: [] });

/** Shaped like what serve-sim returned for zwaailicht in spike 3. */
const tree: AxNode[] = [{
  type: 'Application', AXLabel: 'Zwaailicht', AXUniqueId: null, frame: { x: 0, y: 0, width: 402, height: 874 },
  children: [
    node('Image', 'Map', null, 0, 0, 402, 874), // covers the whole screen
    node('Button', 'Menu', 'NearbySheet.menuButton', 23, 541, 42, 42),
    node('Image', 'Zoek', 'magnifyingglass', 89, 555, 16, 16), // an SF Symbol name, not ours
    node('Image', null, 'VKPointFeature', 246, 218, 39, 42), // MapKit, nothing to name it by
    node('Button', 'Warmoesstraat, Ambulance', 'NearbySheet.incidentRow.599c', 23, 597, 355, 61),
    node('Button', 'Brand afval', 'NearbySheet.incidentRow.b254', 23, 966, 355, 61), // below the screen
    node('Button', 'Half visible', 'NearbySheet.incidentRow.9ea3', 23, 843, 355, 61), // cut by the bottom edge
    node('StaticText', 'Maandag', null, -1558, 773, 11, 76), // scrolled far off to the left
    node('GenericElement', 'Dynamic Island, Empty', null, 154, 14, 95, 37),
    node('GenericElement', '100% battery power', null, 333, 25, 29, 14),
    node('StaticText', '22:23', null, 47, 22, 49, 22),
  ],
}];

test('regions keep what is on screen and ours, clipped, small above large', () => {
  const { screen, regions } = regionsFrom(tree);
  assert.deepEqual(screen, { width: 402, height: 874 });
  assert.deepEqual(regions.map((r) => r.identifier ?? r.label), [
    'NearbySheet.incidentRow.599c', // largest first, so smaller ones are drawn above it
    'NearbySheet.incidentRow.9ea3',
    'NearbySheet.menuButton',
    '22:23',
    'Zoek',
  ]);
  const cut = regions.find((r) => r.identifier === 'NearbySheet.incidentRow.9ea3')!;
  assert.equal(cut.frame.y + cut.frame.height, 874, 'clipped to the bottom of the screen');
  const symbol = regions.find((r) => r.label === 'Zoek')!;
  assert.equal(symbol.identifier, undefined, 'a system identifier is dropped; the label is kept');
});

test('elements that share one of our identifiers become one region', () => {
  const marker: AxNode[] = [{
    type: 'Application', AXLabel: 'Zwaailicht', AXUniqueId: null, frame: { x: 0, y: 0, width: 402, height: 874 },
    children: [
      node('Image', null, 'Map.edgeMarker.7', 368, 280, 24, 23),
      node('Image', 'Driehoek', 'Map.edgeMarker.7', 394, 289, 7, 7),
      node('StaticText', '+1', 'Map.edgeMarker.7', 380, 271, 11, 9),
      node('Button', 'Menu', 'NearbySheet.menuButton', 23, 541, 42, 42),
    ],
  }];
  const { regions } = regionsFrom(marker);
  assert.equal(regions.length, 2);
  const merged = regions.find((r) => r.identifier === 'Map.edgeMarker.7')!;
  assert.deepEqual(merged.frame, { x: 368, y: 271, width: 33, height: 32 });
  assert.equal(merged.kind, 'Group');
  assert.equal(merged.label, 'Driehoek, +1');
});

test('our identifiers follow Screen.element; system ones do not', () => {
  for (const id of ['NearbySheet.menuButton', 'IncidentDetail.backButton', 'NearbySheet.incidentRow.599c3198-3650']) assert.equal(isOurs(id), true, id);
  for (const id of ['magnifyingglass', 'arrowtriangle.up.fill', 'VKPointFeature', '3 of 3 Wi-Fi bars']) assert.equal(isOurs(id), false, id);
});

test('the fingerprint changes when the screen does, and not otherwise', () => {
  const a = regionsFrom(tree).regions;
  assert.equal(fingerprint(a), fingerprint(regionsFrom(structuredClone(tree)).regions));
  const moved = structuredClone(tree);
  moved[0]!.children![1]!.frame!.y = 300;
  assert.notEqual(fingerprint(regionsFrom(moved).regions), fingerprint(a));
  const toggled = structuredClone(tree);
  toggled[0]!.children![1]!.AXValue = 'Uit';
  assert.notEqual(fingerprint(regionsFrom(toggled).regions), fingerprint(a), 'a toggle that flips counts as a change');
});
