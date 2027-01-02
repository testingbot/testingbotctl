import fs from 'node:fs';
import path from 'node:path';
import TestingBotError from '../models/testingbot_error';
import { readZipEntries } from './zip_reader';

/**
 * Checks, before uploading, that an app can run on the requested devices: the
 * CPU architectures of an APK, and whether an iOS app was built for devices or
 * for the simulator. Only combinations that cannot work are refused. When the
 * app can't be read or the OS version isn't given, the run simply goes ahead.
 * TESTINGBOT_SKIP_APP_CHECK=1 turns it off.
 */

interface Target {
  deviceName?: string;
  platformName?: string;
  version?: string;
  realDevice?: string;
}

const ARM = ['arm64-v8a', 'armeabi-v7a', 'armeabi'];
const X86 = ['x86_64', 'x86'];

/** Native ABIs in an APK, from its `lib/<abi>/` folders; none = runs anywhere. */
export function apkAbis(file: string): string[] {
  const abis = new Set<string>();
  for (const { name } of readZipEntries(file)) {
    const abi = /^lib\/([^/]+)\/[^/]+$/.exec(name)?.[1];
    if (abi) abis.add(abi);
  }
  return [...abis].sort();
}

/**
 * What a device runs. The emulators are x86_64; Google's images for Android 11
 * and newer translate ARM code as well. This is `ro.product.cpu.abilist` of
 * the images TestingBot uses. Undefined when the Android version is unknown.
 */
function androidAbis(target: Target): string[] | undefined {
  if (target.realDevice === 'true') return ARM;
  const version = Number.parseInt(target.version ?? '', 10);
  if (Number.isNaN(version)) return undefined;
  if (version <= 10) return X86;
  if (version === 11) return [...X86, ...ARM];
  return ['x86_64', 'arm64-v8a'];
}

/** Finds the app's own Info.plist, not one of a framework or extension. */
function infoPlist(file: string): Buffer | undefined {
  if (fs.statSync(file).isDirectory()) {
    return fs.readFileSync(path.join(file, 'Info.plist'));
  }
  return readZipEntries(file)
    .filter(
      ({ name }) =>
        /^(?:.*\/)?[^/]+\.app\/Info\.plist$/.test(name) &&
        !name.startsWith('__MACOSX/'),
    )
    .sort((a, b) => a.name.length - b.name.length)[0]
    ?.read();
}

/** What an iOS app was built for, from CFBundleSupportedPlatforms. */
export function iosBuild(file: string): 'device' | 'simulator' | undefined {
  // XML and binary plists both hold these names as plain ASCII.
  const plist = infoPlist(file);
  if (!plist) return undefined;
  if (plist.includes('iPhoneSimulator')) return 'simulator';
  return plist.includes('iPhoneOS') ? 'device' : undefined;
}

function describe(target: Target): string {
  const name =
    target.deviceName && target.deviceName !== '*'
      ? `"${target.deviceName}"`
      : 'the device';
  return target.version
    ? `${name} (${target.platformName} ${target.version})`
    : name;
}

function checkApk(file: string, targets: Target[], warnings: string[]) {
  const abis = apkAbis(file);
  if (abis.length === 0) return [];
  const problems: string[] = [];
  const contains = `${path.basename(file)} only contains native code for ${abis.join(', ')}`;
  for (const target of targets) {
    const supported = androidAbis(target);
    if (!supported) continue;
    const real = target.realDevice === 'true';
    if (!abis.some((abi) => supported.includes(abi))) {
      const needed = real ? 'arm64-v8a' : 'x86_64';
      problems.push(
        `${contains}, which ${describe(target)}, ${real ? 'a real device' : 'an emulator'}, cannot run. Build the APK with ${needed} too${
          !real && abis.includes('arm64-v8a')
            ? ', or use Android 11 or newer, or --real-device.'
            : '.'
        }`,
      );
    } else if (
      !real &&
      Number.parseInt(target.version ?? '', 10) === 13 &&
      !abis.includes('x86_64')
    ) {
      warnings.push(
        `${contains}. The Android 13 emulator may not be able to run it: if the app does not install, add x86_64 or use another Android version.`,
      );
    }
  }
  return problems;
}

function checkIosApp(file: string, targets: Target[]): string[] {
  const build = iosBuild(file);
  if (!build) return [];
  return targets.flatMap((target) => {
    const real = target.realDevice === 'true';
    if (real && build === 'simulator') {
      return `${path.basename(file)} was built for the iOS simulator, but ${describe(target)} is a real device. Build it for a device (-sdk iphoneos) as an .ipa, or run on a simulator.`;
    }
    if (!real && build === 'device') {
      return `${path.basename(file)} was built for real iOS devices, but ${describe(target)} is a simulator. Build it for the simulator (-sdk iphonesimulator), or use --real-device.`;
    }
    return [];
  });
}

/**
 * Throws a TestingBotError listing every app and device that cannot work
 * together. Returns warnings for the doubtful ones.
 */
export function checkApps(
  files: string[],
  targets: Target[],
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const warnings: string[] = [];
  if (env.TESTINGBOT_SKIP_APP_CHECK) return warnings;
  const problems: string[] = [];
  for (const file of files) {
    const android = /\.apk$/i.test(file);
    if (!android && !/\.(ipa|app|zip)$/i.test(file)) continue;
    const matching = targets.filter(
      (t) => t.platformName === (android ? 'Android' : 'iOS'),
    );
    try {
      problems.push(
        ...(android
          ? checkApk(file, matching, warnings)
          : checkIosApp(file, matching)),
      );
    } catch {
      // Unreadable: the upload validates the file and has the better message.
    }
  }
  if (problems.length > 0) {
    throw new TestingBotError(
      [
        ...new Set(problems),
        'Set TESTINGBOT_SKIP_APP_CHECK=1 to skip this check.',
      ].join('\n'),
    );
  }
  return [...new Set(warnings)];
}
