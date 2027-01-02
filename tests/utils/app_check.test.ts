import archiver from 'archiver';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apkAbis, checkApps, iosBuild } from '../../src/utils/app_check';

const PLIST = (platform: string) =>
  `<plist><dict><key>LSRequiresIPhoneOS</key><true/><key>CFBundleSupportedPlatforms</key><array><string>${platform}</string></array></dict></plist>`;
const emulator = (version?: string) => ({
  platformName: 'Android',
  deviceName: 'Pixel 9',
  version,
});
const realAndroid = { ...emulator('14'), realDevice: 'true' };
const simulator = { platformName: 'iOS', deviceName: 'iPhone 16' };
const realIos = { ...simulator, realDevice: 'true' };

describe('app check', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-check-'));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  async function zip(name: string, files: Record<string, string>) {
    const file = path.join(dir, name);
    const output = fs.createWriteStream(file);
    const archive = archiver('zip');
    archive.pipe(output);
    for (const [entry, body] of Object.entries(files)) {
      archive.append(body, { name: entry });
    }
    const closed = new Promise((r) => output.on('close', r));
    await archive.finalize();
    await closed;
    return file;
  }
  const apk = (...abis: string[]) =>
    zip('app.apk', {
      'AndroidManifest.xml': 'x',
      'assets/lib/mips/x.so': 'x',
      ...Object.fromEntries(abis.map((abi) => [`lib/${abi}/libapp.so`, 'x'])),
    });
  const run = (file: string, ...targets: object[]) =>
    checkApps([file], targets, {});

  test('reads the ABIs from lib/ only', async () => {
    expect(apkAbis(await apk('x86_64', 'arm64-v8a'))).toEqual([
      'arm64-v8a',
      'x86_64',
    ]);
  });

  test.each([
    [['arm64-v8a'], emulator('10')],
    [['arm64-v8a', 'armeabi-v7a'], emulator('9.0')],
    [['armeabi-v7a'], emulator('14')],
    [['x86'], emulator('15')],
    [['x86_64', 'x86'], realAndroid],
  ])('refuses an APK with %j on %j', async (abis, target) => {
    const file = await apk(...abis);
    expect(() => run(file, target)).toThrow(/only contains native code for/);
    expect(
      checkApps([file], [target], { TESTINGBOT_SKIP_APP_CHECK: '1' }),
    ).toEqual([]);
  });

  test.each([
    [[], emulator('9')],
    [['arm64-v8a'], emulator('11')],
    [['armeabi-v7a'], emulator('11')],
    [['arm64-v8a'], emulator('12')],
    [['arm64-v8a'], emulator('14')],
    [['arm64-v8a'], emulator()],
    [['arm64-v8a', 'x86_64'], emulator('10')],
    [['x86_64'], emulator('13')],
    [['arm64-v8a'], realAndroid],
    [['armeabi-v7a'], realAndroid],
  ])('accepts an APK with %j on %j', async (abis, target) => {
    expect(run(await apk(...abis), target)).toEqual([]);
  });

  test('warns about ARM-only on the Android 13 emulator', async () => {
    expect(run(await apk('arm64-v8a'), emulator('13'))[0]).toMatch(
      /may not be able to run it/,
    );
  });

  test('names every device of a matrix that cannot run the app', async () => {
    const file = await apk('arm64-v8a');
    expect(() => run(file, emulator('14'), emulator('10'))).toThrow(
      /"Pixel 9" \(Android 10\), an emulator.*use Android 11 or newer/,
    );
  });

  test('an iOS app must match simulator or device', async () => {
    const sim = await zip('sim.zip', {
      'Products/App.app/Frameworks/X.framework/Info.plist': PLIST('iPhoneOS'),
      'Products/App.app/PlugIns/W.app/Info.plist': PLIST('iPhoneOS'),
      'Products/App.app/Info.plist': PLIST('iPhoneSimulator'),
    });
    const ipa = await zip('app.ipa', {
      'Payload/App.app/Info.plist': PLIST('iPhoneOS'),
    });
    expect(iosBuild(sim)).toBe('simulator');
    expect(run(sim, simulator)).toEqual([]);
    expect(() => run(sim, realIos)).toThrow(/built for the iOS simulator/);
    expect(run(ipa, realIos)).toEqual([]);
    expect(() => run(ipa, simulator)).toThrow(/built for real iOS devices/);
  });

  test('reads an unzipped .app', () => {
    const app = path.join(dir, 'My.app');
    fs.mkdirSync(app);
    fs.writeFileSync(path.join(app, 'Info.plist'), PLIST('iPhoneOS'));
    expect(() => run(app, simulator)).toThrow(/is a simulator/);
  });

  test('says nothing about files it cannot read or does not know', async () => {
    const broken = path.join(dir, 'broken.apk');
    fs.writeFileSync(broken, 'not a zip');
    expect(run(broken, emulator('10'))).toEqual([]);
    expect(run(path.join(dir, 'missing.apk'), emulator('10'))).toEqual([]);
    expect(run('https://example.com/app.aab', emulator('10'))).toEqual([]);
    expect(run(await zip('x.zip', { 'a.txt': 'x' }), realIos)).toEqual([]);
  });
});
