import test from 'node:test';
import assert from 'node:assert/strict';
import { WEB_DEVICES, deviceSize, matchDevice } from '../src/model/devices.ts';

test('a size that is exactly a device is named, in either orientation', () => {
  assert.equal(matchDevice(402, 874)?.device.name, 'iPhone 18 Pro');
  assert.equal(matchDevice(874, 402)?.turned, true);
  assert.equal(matchDevice(1376, 1032)?.device.name, '13" iPad Pro');
  assert.equal(matchDevice(1280, 800)?.device.name, 'Desktop');
});

test('computers do not turn, and an unknown size matches nothing', () => {
  assert.equal(matchDevice(800, 1280), undefined);
  assert.equal(matchDevice(500, 500), undefined);
});

test('choosing a device that turns keeps the page on its side', () => {
  const pro = WEB_DEVICES.find(d => d.id === 'iphone-18-pro')!;
  assert.deepEqual(deviceSize(pro, { width: 1280, height: 800 }), { width: 874, height: 402 });
  assert.deepEqual(deviceSize(pro, { width: 390, height: 844 }), { width: 402, height: 874 });
  const mac = WEB_DEVICES.find(d => d.id === 'macbook-pro-14')!;
  assert.deepEqual(deviceSize(mac, { width: 844, height: 390 }), { width: 1512, height: 982 });
});

test('every device fits what the size fields accept', () => {
  for (const d of WEB_DEVICES) assert.ok(d.width >= 240 && d.width <= 3840 && d.height >= 240 && d.height <= 3840, d.name);
});
