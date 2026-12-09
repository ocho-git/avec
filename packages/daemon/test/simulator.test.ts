// A `simctl` call that hangs is stopped instead of holding the simulator's queue for good.
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { inputCut, Simulator, simctlTimeout, sizeFor } from '../src/capture/simulator.ts';

test('a simctl call that hangs is stopped at its time limit', async () => {
  const bin = mkdtempSync(join(tmpdir(), 'avec-xcrun-'));
  const path = process.env.PATH;
  try {
    writeFileSync(join(bin, 'xcrun'), '#!/bin/sh\nsleep 30\n');
    chmodSync(join(bin, 'xcrun'), 0o755);
    process.env.PATH = `${bin}:${path}`;
    const sim = new Simulator('fake-udid');
    sim.timeouts = { short: 200, long: 400 };
    const started = Date.now();
    await assert.rejects(sim.simctl('io', 'fake-udid', 'screenshot', 'x.png'));
    assert.ok(Date.now() - started < 5000, 'stopped, not waited out');
  } finally {
    process.env.PATH = path;
    rmSync(bin, { recursive: true, force: true });
  }
  assert.equal(simctlTimeout(['bootstatus', 'x', '-b']), 5 * 60_000);
  assert.equal(simctlTimeout(['launch', 'x', 'y']), 60_000);
});

// Xcode 27's Device Hub cuts a simulator's own touch input on every boot. It is checked before anything runs, and
// repaired only when cut.
test('input cut by the Device Hub is repaired, and left alone when it is not cut', async () => {
  const bin = mkdtempSync(join(tmpdir(), 'avec-xcrun-'));
  const path = process.env.PATH;
  const log = join(bin, 'calls');
  const flag = join(bin, 'flag');
  try {
    // A fake xcrun: logs every call, and answers the flag check with what `flag` holds.
    writeFileSync(join(bin, 'xcrun'), `#!/bin/sh\necho "$*" >> ${log}\ncase "$*" in *"notifyutil -g"*) echo "com.apple.coredevice.dtuhidd.active $(cat ${flag})";; esac\n`);
    chmodSync(join(bin, 'xcrun'), 0o755);
    process.env.PATH = `${bin}:${path}`;
    const calls = () => readFileSync(log, 'utf8').trim().split('\n');

    writeFileSync(flag, '0');
    const sim = new Simulator('fake-udid', 5555);
    assert.equal(await sim.repairInput(), false);
    assert.deepEqual(calls(), ['simctl spawn fake-udid notifyutil -g com.apple.coredevice.dtuhidd.active']);
    assert.equal(sim.port, 5555, 'serve-sim is left attached');

    writeFileSync(log, '');
    writeFileSync(flag, '1');
    assert.equal(await sim.repairInput(), true);
    // serve-sim -k looks the device up through the same xcrun; that is serve-sim's, not ours.
    assert.deepEqual(calls().filter((c) => c && !c.startsWith('simctl list')), [
      'simctl spawn fake-udid notifyutil -g com.apple.coredevice.dtuhidd.active',
      'simctl spawn fake-udid notifyutil -s com.apple.coredevice.dtuhidd.active 0',
      'simctl spawn fake-udid launchctl kickstart -k system/com.apple.backboardd',
      'simctl bootstatus fake-udid -b',
    ]);
    assert.equal(sim.port, 0, 'serve-sim is attached again');
    assert.equal(inputCut('com.apple.coredevice.dtuhidd.active 1\n'), true);
    assert.equal(inputCut('com.apple.coredevice.dtuhidd.active 0'), false);
  } finally {
    process.env.PATH = path;
    rmSync(bin, { recursive: true, force: true });
  }
});

test('a prompt\'s shape is tapped only while iOS\'s own process is in front; a screen of the app\'s with the same shape is left alone', async () => {
  const button = (label: string, x: number) => ({ kind: 'Button', label, frame: { x, y: 494, width: 140, height: 48 } });
  const elements = [{ kind: 'StaticText', label: 'Welcome', frame: { x: 71, y: 366, width: 260, height: 42 } }, button('Later', 57), button('Start', 205)];
  const reading = { screen: { width: 402, height: 874 }, regions: [], elements, nameless: true };
  for (const [front, taps] of [['com.example.app', 0], ['com.apple.springboard', 1]] as const) {
    const sim = new Simulator('fake-udid');
    let tapped = 0, prompt = true;
    Object.assign(sim, {
      async tree() { return prompt ? reading : { ...reading, elements: [], nameless: false }; },
      async screenshot() { return Buffer.alloc(0); },
      async foreground() { return front; },
      async tap() { tapped++; prompt = false; },
    });
    const shot = await sim.capture(0, 0);
    assert.equal(tapped, taps, front);
    assert.equal(shot.nameless, front === 'com.example.app' ? true : undefined);
  }
});

test('a reading of 0 × 0 right after a launch takes the last good size of the device; with none yet it stays 0', async () => {
  const sim = new Simulator('fake-udid');
  let screen = { width: 0, height: 0 };
  Object.assign(sim, {
    async tree() { if (screen.width && screen.height) sim.screen = screen; return { screen, regions: [], elements: [] }; },
    async screenshot() { return Buffer.alloc(0); },
    async foreground() { return 'com.example.app'; },
  });
  assert.deepEqual((await sim.capture(0, 0)).screen, { width: 0, height: 0 }, 'nothing good read yet: left as it is, and the still is refused');
  screen = { width: 402, height: 874 };
  await sim.capture(0, 0);
  screen = { width: 0, height: 0 };
  assert.deepEqual((await sim.capture(0, 0)).screen, { width: 402, height: 874 });
});

test('a last good size is checked against the screenshot: turned when the picture is turned, else the picture at the device\'s own scale', () => {
  const png = (w: number, h: number) => { const b = Buffer.alloc(33); b.write('\x89PNG\r\n\x1a\n', 0, 'binary'); b.writeUInt32BE(13, 8); b.write('IHDR', 12, 'ascii'); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20); return b; };
  const last = { width: 402, height: 874 };
  assert.deepEqual(sizeFor(png(1206, 2622), last), last, 'the same shape');
  assert.deepEqual(sizeFor(png(2622, 1206), last), { width: 874, height: 402 }, 'turned');
  assert.deepEqual(sizeFor(png(2208, 1530), last, 3), { width: 736, height: 510 }, 'another screen: the picture at the device\'s scale');
  assert.deepEqual(sizeFor(png(2048, 2732), { width: 430, height: 932 }, 2), { width: 1024, height: 1366 }, 'a 2x picture is read at 2x, not from the long side');
  assert.deepEqual(sizeFor(png(2208, 1530), last), { width: 0, height: 0 }, 'another shape and no known scale: refused');
  assert.deepEqual(sizeFor(Buffer.alloc(0), last), last, 'no picture to check against');
});

test('a permission simctl does not know fails the app\'s launch', async () => {
  const sim = new Simulator('fake-udid');
  Object.assign(sim, {
    async simctl(...args: string[]) {
      if (args[0] === 'privacy' && args[2] === 'grant' && args[3] === 'camra') throw new Error('Unknown service');
      return { stdout: '', stderr: '' };
    },
    async simctlWith() { return { stdout: '', stderr: '' }; },
  });
  await assert.rejects(sim.launch('com.example.app', { permissions: ['camra'] }), /Unknown service/);
  await sim.launch('com.example.app', { permissions: ['photos'] });
  // The preview host's own preset is not strict: a host draws whatever the map grants it can.
  await sim.presetPrivacy('com.example.host', { permissions: ['camra'] });
});

test('the Duo is only ever the simulator Avec made, by the UDID it kept: one someone else named the same is left alone', async () => {
  const { macDuo, DUO_NAME } = await import('../src/capture/duo.ts');
  const bin = mkdtempSync(join(tmpdir(), 'avec-xcrun-'));
  const path = process.env.PATH;
  const made = 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE';
  const theirs = '11111111-2222-3333-4444-555555555555';
  const log = join(bin, 'calls');
  try {
    // A fake xcrun: someone else's simulator carries the Duo's name; one made by `create` is listed from then on.
    writeFileSync(join(bin, 'xcrun'), `#!/bin/sh
echo "$@" >> "${log}"
case "$2 $3" in
  "list devices") if [ -f "${bin}/made" ]; then echo '{"devices":{"r":[{"name":"${DUO_NAME}","udid":"${theirs}"},{"name":"${DUO_NAME}","udid":"${made}"}]}}'; else echo '{"devices":{"r":[{"name":"${DUO_NAME}","udid":"${theirs}"}]}}'; fi ;;
  "list runtimes") echo '{"runtimes":[{"identifier":"ios27","isAvailable":true,"supportedDeviceTypes":[{"identifier":"com.apple.CoreSimulator.SimDeviceType.iPhone-Duo"}]}]}' ;;
  "create ${DUO_NAME}"*) touch "${bin}/made"; echo "${made}" ;;
esac
`);
    chmodSync(join(bin, 'xcrun'), 0o755);
    process.env.PATH = `${bin}:${path}`;
    let kept: string | undefined;
    const devices = macDuo(() => { throw new Error('not used'); }, '/dev/null', { get: () => kept, set: (udid) => { kept = udid; } });
    assert.equal(await devices.find(), made, 'made its own, not the one named the same');
    assert.equal(kept, made, 'and kept its UDID');
    assert.equal(await devices.find(), made, 'found again by that UDID');
    assert.equal(readFileSync(log, 'utf8').split('\n').filter((l) => l.includes('create')).length, 1, 'made once');
  } finally {
    process.env.PATH = path;
    rmSync(bin, { recursive: true, force: true });
  }
});

test('an install says Avec ended only the app it installed over, by the bundle in its Info.plist', async () => {
  const { endedByAvec } = await import('../src/capture/simulator.ts');
  const dir = mkdtempSync(join(tmpdir(), 'avec-app-'));
  try {
    const app = join(dir, 'Host.app');
    mkdirSync(app);
    writeFileSync(join(app, 'Info.plist'), '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.example.installed</string></dict></plist>\n');
    const sim = new Simulator('INSTALL-UDID');
    Object.assign(sim, { async simctl() { return { stdout: '', stderr: '' }; } });
    await sim.install(app);
    assert.ok(endedByAvec('INSTALL-UDID', 'com.example.installed') > 0);
    assert.equal(endedByAvec('INSTALL-UDID', 'com.example.other'), 0, 'another app on the same simulator');
    // No Info.plist to read: nothing is marked, not every app.
    const unknown = join(dir, 'Unknown.app');
    mkdirSync(unknown);
    const other = new Simulator('UNKNOWN-UDID');
    Object.assign(other, { async simctl() { return { stdout: '', stderr: '' }; } });
    await other.install(unknown);
    assert.equal(endedByAvec('UNKNOWN-UDID', 'com.example.host'), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the status bar is put back only when it is exactly what an older Avec set', async () => {
  const { isAvecStatusBar } = await import('../src/capture/simulator.ts');
  const head = 'Current Status Bar Overrides:\n=============================\n';
  const avec = `${head}Time: 09:41\nDataNetworkType: 11\nWiFi Mode: 3, WiFi Bars: 3\nCell Mode: 3, Cell Bars: 4\nOperator Name: Carrier\nBattery State: 2, Battery Level: 100, Not Charging: 0\n`;
  assert.equal(isAvecStatusBar(avec), true, 'as measured on iOS 27.1');
  assert.equal(isAvecStatusBar(head), false, 'no override: nothing to put back');
  assert.equal(isAvecStatusBar(avec.replace('09:41', '10:10')), false, 'another time: the person’s');
  assert.equal(isAvecStatusBar(avec.replace('Operator Name: Carrier', 'Operator Name: Avec')), false, 'another operator');
  assert.equal(isAvecStatusBar(`${avec}Bluetooth: 1\n`), false, 'one more override');
});
