import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clipToScreen, isOwnIdentifier, kindName, rectText, regionAt, visibleRegions } from '../src/regions.ts';
import { region, SCREEN } from './helpers.ts';

test('regions are clipped to the screen', () => {
  assert.deepEqual(clipToScreen({ x: -20, y: 850, width: 100, height: 100 }, SCREEN), { x: 0, y: 850, width: 80, height: 24 });
  assert.deepEqual(clipToScreen({ x: 10, y: 10, width: 20, height: 20 }, SCREEN), { x: 10, y: 10, width: 20, height: 20 });
});

test('regions that are off screen, or show less than a point, are dropped', () => {
  assert.equal(clipToScreen({ x: -1558, y: 773, width: 11, height: 76 }, SCREEN), null);
  assert.equal(clipToScreen({ x: 23, y: 904, width: 355, height: 61 }, SCREEN), null);
  assert.equal(clipToScreen({ x: -9.5, y: 100, width: 10, height: 30 }, SCREEN), null);
});

test('our identifiers follow Screen.element; system ones do not', () => {
  for (const id of ['NearbySheet.menuButton', 'SheetHeader.backButton', 'NearbySheet.incidentRow.599c3198-3650-4f5a-a32d-695a8770e202']) {
    assert.ok(isOwnIdentifier(id), id);
  }
  for (const id of ['magnifyingglass', 'arrowtriangle.up.fill', 'VKPointFeature', '3 of 3 Wi-Fi bars', '', undefined, null]) {
    assert.ok(!isOwnIdentifier(id), String(id));
  }
});

test('a region that covers the whole screen is dropped', () => {
  const out = visibleRegions([region('Image', 0, 0, 402, 874, { label: 'Map' }), region('Button', 23, 541, 42, 42)], SCREEN);
  assert.deepEqual(out.map((r) => r.kind), ['Button']);
});

test('status bar items and map features are dropped; SF Symbol names are hidden but the element stays', () => {
  const out = visibleRegions(
    [
      region('StaticText', 57, 22, 50, 22, { label: '22:24' }),
      region('GenericElement', 307, 26, 17, 13, { identifier: '3 of 3 Wi-Fi bars' }),
      region('GenericElement', 154, 14, 95, 37, { label: 'Dynamic Island, Empty' }),
      region('GenericElement', 251, 246, 30, 30, { label: 'Map pin', identifier: 'VKPointFeature' }),
      region('Image', 89, 555, 16, 16, { label: 'Zoek', identifier: 'magnifyingglass' }),
      region('Button', 23, 541, 42, 42, { label: 'Menu', identifier: 'NearbySheet.menuButton' }),
    ],
    SCREEN,
    'ios',
  );
  assert.deepEqual(out.map((r) => [r.label, r.identifier]), [
    ['Zoek', undefined],
    ['Menu', 'NearbySheet.menuButton'],
  ]);
});

test('an element of ours in the status bar band is kept', () => {
  const out = visibleRegions([region('Button', 10, 10, 30, 30, { identifier: 'Banner.close' })], SCREEN, 'ios');
  assert.equal(out.length, 1);
});

test('web stills have no status bar', () => {
  const out = visibleRegions([region('Link', 10, 10, 30, 30, { label: 'Home' })], { width: 1280, height: 800 }, 'web');
  assert.equal(out.length, 1);
});

test('regions come smallest first and remember where they were in the frame', () => {
  const out = visibleRegions([region('Group', 8, 415, 386, 451), region('Image', 83, 65, 24, 23), region('Button', 23, 597, 355, 61)], SCREEN);
  assert.deepEqual(out.map((r) => r.kind), ['Image', 'Button', 'Group']);
  assert.deepEqual(out.map((r) => r.index), [1, 2, 0]);
});

test('the reported frame is kept beside the clipped one', () => {
  const [r] = visibleRegions([region('Button', 23, 843, 355, 61)], SCREEN);
  assert.deepEqual(r?.rect, { x: 23, y: 843, width: 355, height: 31 });
  assert.deepEqual(r?.frame, { x: 23, y: 843, width: 355, height: 61 });
});

test('a point selects the most specific region under it', () => {
  const regions = visibleRegions(
    [
      region('Group', 8, 415, 386, 451),
      region('Button', 23, 597, 355, 61, { identifier: 'NearbySheet.incidentRow.1' }),
      region('Image', 40, 610, 24, 23),
    ],
    SCREEN,
  );
  assert.equal(regionAt(regions, { x: 50, y: 620 })?.kind, 'Image');
  assert.equal(regionAt(regions, { x: 200, y: 620 })?.identifier, 'NearbySheet.incidentRow.1');
  assert.equal(regionAt(regions, { x: 200, y: 500 })?.kind, 'Group');
  assert.equal(regionAt(regions, { x: 200, y: 100 }), null);
});

test('when two regions are the same element, the one with an identifier is taken', () => {
  const regions = visibleRegions(
    [
      region('StaticText', 114, 553, 194, 20, { label: 'Keizersgracht, Amsterdam' }),
      region('TextField', 114, 552, 201, 21, { identifier: 'NearbySheet.searchField' }),
    ],
    SCREEN,
  );
  assert.equal(regionAt(regions, { x: 150, y: 560 })?.identifier, 'NearbySheet.searchField');
});

test('kinds and frames read as words', () => {
  assert.equal(kindName('StaticText'), 'Static text');
  assert.equal(kindName('GenericElement'), 'Generic element');
  assert.equal(kindName('Button'), 'Button');
  assert.equal(rectText({ x: 22.6, y: 597.4, width: 355, height: 61.3 }), '23, 597 · 355 × 61 pt');
});
