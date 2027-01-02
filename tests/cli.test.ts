import program from './../src/cli';
import logger from './../src/logger';
import Auth from './../src/auth';
import Espresso from './../src/providers/espresso';
import XCUITest from './../src/providers/xcuitest';
import Maestro from './../src/providers/maestro';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JsonOutput } from './../src/utils/json_output';
import * as account from './../src/providers/account';
import Credentials from './../src/models/credentials';
import { ciRepoMetadata } from './../src/utils/ci_env';

jest.mock('./../src/logger');
jest.mock('./../src/auth');
jest.mock('./../src/providers/espresso');
jest.mock('./../src/providers/xcuitest');
jest.mock('./../src/providers/maestro');
// Keep the suite hermetic when it runs inside CI itself (GITHUB_ACTIONS etc.).
jest.mock('./../src/utils/ci_env', () => ({
  ciRepoMetadata: jest.fn(() => ({})),
}));
jest.mock('./../src/utils/ci_summary', () => ({
  publishCiSummary: jest.fn(),
}));
jest.mock('./../src/providers/account', () => ({
  ...jest.requireActual('./../src/providers/account'),
  fetchAccount: jest.fn(),
  listDevices: jest.fn(),
  removeSavedCredentials: jest.fn(),
}));

const mockGetCredentials = Auth.getCredentials as jest.Mock;

function lastConstructorOptions<T>(ctor: unknown): T {
  const calls = (ctor as unknown as jest.Mock).mock.calls;
  return calls[calls.length - 1][1] as T;
}

describe('TestingBotCTL CLI', () => {
  let mockEspressoRun: jest.Mock;
  let mockMaestroRun: jest.Mock;
  let mockXCUITestRun: jest.Mock;

  beforeEach(() => {
    mockEspressoRun = jest.fn();
    Espresso.prototype.run = mockEspressoRun;

    mockMaestroRun = jest.fn();
    Maestro.prototype.run = mockMaestroRun;

    mockXCUITestRun = jest.fn();
    XCUITest.prototype.run = mockXCUITestRun;

    // The providers are automocked, so give toJsonOutput a realistic shape:
    // the CLI derives the exit code from `outcome`, not from `success` alone.
    const fakeJson =
      (provider: JsonOutput['provider']) =>
      (result: { success: boolean; outcome: JsonOutput['outcome'] }) => ({
        provider,
        outcome: result.outcome,
        success: result.success,
        appId: 1234,
        runs: [],
      });
    Espresso.prototype.toJsonOutput = jest.fn(fakeJson('espresso'));
    Maestro.prototype.toJsonOutput = jest.fn(fakeJson('maestro'));
    XCUITest.prototype.toJsonOutput = jest.fn(fakeJson('xcuitest'));

    jest
      .spyOn(process, 'exit')
      .mockImplementation((code?: string | number | null) => {
        throw new Error(`process.exit called with code: ${code}`);
      });
  });

  afterEach(() => {
    jest.clearAllMocks();
    process.exitCode = 0;
  });

  test('espresso command should call espresso.run() with valid options', async () => {
    mockGetCredentials.mockResolvedValue({ apiKey: 'test-api-key' });
    mockEspressoRun.mockResolvedValue({ success: true, runs: [] });

    await program.parseAsync([
      'node',
      'cli',
      'espresso',
      '--app',
      'app.apk',
      '--device',
      'Pixel 6',
      '--test-app',
      'test-app.apk',
    ]);

    expect(mockEspressoRun).toHaveBeenCalledTimes(1);
    const opts = lastConstructorOptions<{
      app: string;
      testApp: string;
      device?: string;
    }>(Espresso);
    expect(opts.app).toBe('app.apk');
    expect(opts.testApp).toBe('test-app.apk');
    expect(opts.device).toBe('Pixel 6');
  });

  test('espresso command should accept positional arguments', async () => {
    mockGetCredentials.mockResolvedValue({ apiKey: 'test-api-key' });
    mockEspressoRun.mockResolvedValue({ success: true, runs: [] });

    await program.parseAsync([
      'node',
      'cli',
      'espresso',
      'app.apk',
      'test-app.apk',
      '--device',
      'Pixel 6',
    ]);

    expect(mockEspressoRun).toHaveBeenCalledTimes(1);
    const opts = lastConstructorOptions<{
      app: string;
      testApp: string;
      device?: string;
    }>(Espresso);
    expect(opts.app).toBe('app.apk');
    expect(opts.testApp).toBe('test-app.apk');
    expect(opts.device).toBe('Pixel 6');
  });

  test('espresso command should accept filtering options', async () => {
    mockGetCredentials.mockResolvedValue({ apiKey: 'test-api-key' });
    mockEspressoRun.mockResolvedValue({ success: true, runs: [] });

    await program.parseAsync([
      'node',
      'cli',
      'espresso',
      '--app',
      'app.apk',
      '--test-app',
      'test-app.apk',
      '--device',
      'Pixel 6',
      '--class',
      'com.example.LoginTest,com.example.HomeTest',
      '--annotation',
      'com.example.SmokeTest',
      '--size',
      'small,medium',
    ]);

    expect(mockEspressoRun).toHaveBeenCalledTimes(1);
    const opts = lastConstructorOptions<{
      class?: string[];
      annotation?: string[];
      size?: string[];
    }>(Espresso);
    expect(opts.class).toEqual([
      'com.example.LoginTest',
      'com.example.HomeTest',
    ]);
    expect(opts.annotation).toEqual(['com.example.SmokeTest']);
    expect(opts.size).toEqual(['small', 'medium']);
  });

  test('espresso command should accept geolocation and network options', async () => {
    mockGetCredentials.mockResolvedValue({ apiKey: 'test-api-key' });
    mockEspressoRun.mockResolvedValue({ success: true, runs: [] });

    await program.parseAsync([
      'node',
      'cli',
      'espresso',
      '--app',
      'app.apk',
      '--test-app',
      'test-app.apk',
      '--device',
      'Pixel 6',
      '--geo-country-code',
      'DE',
      '--throttle-network',
      '3G',
      '--language',
      'de',
    ]);

    expect(mockEspressoRun).toHaveBeenCalledTimes(1);
    const opts = lastConstructorOptions<{
      geoCountryCode?: string;
      throttleNetwork?: string;
      language?: string;
    }>(Espresso);
    expect(opts.geoCountryCode).toBe('DE');
    expect(opts.throttleNetwork).toBe('3G');
    expect(opts.language).toBe('de');
  });

  test('espresso command should accept tunnel options', async () => {
    mockGetCredentials.mockResolvedValue({ apiKey: 'test-api-key' });
    mockEspressoRun.mockResolvedValue({ success: true, runs: [] });

    await program.parseAsync([
      'node',
      'cli',
      'espresso',
      '--app',
      'app.apk',
      '--test-app',
      'test-app.apk',
      '--tunnel',
      '--tunnel-identifier',
      'my-tunnel',
    ]);

    expect(mockEspressoRun).toHaveBeenCalledTimes(1);
    const opts = lastConstructorOptions<{
      tunnel: boolean;
      tunnelIdentifier?: string;
    }>(Espresso);
    expect(opts.tunnel).toBe(true);
    expect(opts.tunnelIdentifier).toBe('my-tunnel');
  });

  test('espresso command should accept -t shorthand for tunnel', async () => {
    mockGetCredentials.mockResolvedValue({ apiKey: 'test-api-key' });
    mockEspressoRun.mockResolvedValue({ success: true, runs: [] });

    await program.parseAsync([
      'node',
      'cli',
      'espresso',
      '--app',
      'app.apk',
      '--test-app',
      'test-app.apk',
      '-t',
    ]);

    expect(mockEspressoRun).toHaveBeenCalledTimes(1);
    const opts = lastConstructorOptions<{ tunnel: boolean }>(Espresso);
    expect(opts.tunnel).toBe(true);
  });

  // TestingBot routes Maestro/Espresso/XCUITest runs through a running tunnel
  // on its own; --no-tunnel sends tunnel: false so it does not.
  test('maestro --no-tunnel sends tunnel: false', async () => {
    mockGetCredentials.mockResolvedValue({ apiKey: 'k' });
    mockMaestroRun.mockResolvedValue({ success: true, runs: [] });
    await program.parseAsync([
      'node',
      'cli',
      'maestro',
      'a.apk',
      'f',
      '--no-tunnel',
    ]);
    const opts = lastConstructorOptions<{
      tunnel: boolean;
      noTunnel: boolean;
      tunnelIdentifier?: string;
      getCapabilities: () => Record<string, unknown>;
    }>(Maestro);
    expect(opts.tunnel).toBe(false);
    expect(opts.noTunnel).toBe(true);
    expect(opts.tunnelIdentifier).toBeUndefined();
    expect(opts.getCapabilities().tunnel).toBe(false);
  });

  test('maestro without tunnel flags leaves the tunnel capability unset', async () => {
    mockGetCredentials.mockResolvedValue({ apiKey: 'k' });
    mockMaestroRun.mockResolvedValue({ success: true, runs: [] });
    await program.parseAsync(['node', 'cli', 'maestro', 'a.apk', 'f']);
    const opts = lastConstructorOptions<{
      noTunnel: boolean;
      getCapabilities: () => Record<string, unknown>;
    }>(Maestro);
    expect(opts.noTunnel).toBe(false);
    expect(opts.getCapabilities()).not.toHaveProperty('tunnel');
  });

  test('espresso --no-tunnel sends tunnel: false', async () => {
    mockGetCredentials.mockResolvedValue({ apiKey: 'test-api-key' });
    mockEspressoRun.mockResolvedValue({ success: true, runs: [] });
    await program.parseAsync([
      'node',
      'cli',
      'espresso',
      '--app',
      'app.apk',
      '--test-app',
      'test-app.apk',
      '--no-tunnel',
    ]);
    const opts = lastConstructorOptions<{
      noTunnel: boolean;
      getCapabilities: () => Record<string, unknown>;
    }>(Espresso);
    expect(opts.noTunnel).toBe(true);
    expect(opts.getCapabilities().tunnel).toBe(false);
  });

  test('espresso command should accept device configuration options', async () => {
    mockGetCredentials.mockResolvedValue({ apiKey: 'test-api-key' });
    mockEspressoRun.mockResolvedValue({ success: true, runs: [] });

    await program.parseAsync([
      'node',
      'cli',
      'espresso',
      '--app',
      'app.apk',
      '--test-app',
      'test-app.apk',
      '--device',
      'Pixel 6',
      '--platform-version',
      '14',
      '--real-device',
      '--locale',
      'en_US',
      '--timezone',
      'America/New_York',
    ]);

    expect(mockEspressoRun).toHaveBeenCalledTimes(1);
    const opts = lastConstructorOptions<{
      realDevice: boolean;
      locale?: string;
    }>(Espresso);
    expect(opts.realDevice).toBe(true);
    expect(opts.locale).toBe('en_US');
  });

  describe('.testingbot.yml', () => {
    let dir: string;
    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-cli-config-'));
      process.env.TESTINGBOT_CONFIG = path.join(dir, '.testingbot.yml');
    });
    afterEach(() => {
      process.env.TESTINGBOT_CONFIG = 'none';
      fs.rmSync(dir, { recursive: true, force: true });
    });

    test('a bare "testingbot maestro" runs with the configured app, flows and device', async () => {
      fs.writeFileSync(
        path.join(dir, '.testingbot.yml'),
        'maestro:\n  app: app.apk\n  flows: [.maestro]\n  device: Pixel 9\n  platform-version: "15"\n',
      );
      mockGetCredentials.mockResolvedValue({ apiKey: 'k' });
      mockMaestroRun.mockResolvedValue({ success: true, runs: [] });
      await program.parseAsync(['node', 'cli', 'maestro']);
      expect(mockMaestroRun).toHaveBeenCalledTimes(1);
      const opts = lastConstructorOptions<{
        app: string;
        flows: string[];
        device?: string;
      }>(Maestro);
      expect(opts.app).toBe(path.join(dir, 'app.apk'));
      expect(opts.flows).toEqual([path.join(dir, '.maestro')]);
      expect(opts.device).toBe('Pixel 9');
      expect(logger.info).toHaveBeenCalledWith(
        expect.stringMatching(
          /^Using app, flows, device, platformVersion from /,
        ),
      );
    });

    test('an alias on the command line beats the config value', async () => {
      fs.writeFileSync(
        path.join(dir, '.testingbot.yml'),
        'maestro:\n  deviceVersion: "15"\n',
      );
      mockGetCredentials.mockResolvedValue({ apiKey: 'k' });
      mockMaestroRun.mockResolvedValue({ success: true, runs: [] });
      await program.parseAsync([
        'node',
        'cli',
        'maestro',
        'a.apk',
        'f',
        '--platform-version',
        '14',
      ]);
      expect(
        lastConstructorOptions<{ version?: string }>(Maestro).version,
      ).toBe('14');
    });
  });

  describe('flag aliases across commands', () => {
    type VersionLocale = { version?: string; locale?: string };

    test('maestro accepts --device-version / --platform-version and --locale', async () => {
      mockGetCredentials.mockResolvedValue({ apiKey: 'k' });
      mockMaestroRun.mockResolvedValue({ success: true, runs: [] });
      await program.parseAsync([
        'node',
        'cli',
        'maestro',
        'app.apk',
        './flows',
        '--device-version',
        '15',
        '--locale',
        'de_DE',
      ]);
      let opts = lastConstructorOptions<VersionLocale>(Maestro);
      expect(opts.version).toBe('15');
      expect(opts.locale).toBe('de_DE');

      await program.parseAsync([
        'node',
        'cli',
        'maestro',
        'app.apk',
        './flows',
        '--platform-version',
        '14',
      ]);
      opts = lastConstructorOptions<VersionLocale>(Maestro);
      expect(opts.version).toBe('14');
    });

    test('the canonical flag wins over an alias', async () => {
      mockGetCredentials.mockResolvedValue({ apiKey: 'k' });
      mockMaestroRun.mockResolvedValue({ success: true, runs: [] });
      await program.parseAsync([
        'node',
        'cli',
        'maestro',
        'app.apk',
        './flows',
        '--deviceVersion',
        '16',
        '--platform-version',
        '14',
      ]);
      expect(lastConstructorOptions<VersionLocale>(Maestro).version).toBe('16');
    });

    test('espresso and xcuitest accept --device-version and --device-locale', async () => {
      mockGetCredentials.mockResolvedValue({ apiKey: 'k' });
      mockEspressoRun.mockResolvedValue({ success: true, runs: [] });
      mockXCUITestRun.mockResolvedValue({ success: true, runs: [] });
      await program.parseAsync([
        'node',
        'cli',
        'espresso',
        'a.apk',
        't.apk',
        '--device-version',
        '14',
        '--device-locale',
        'fr_FR',
      ]);
      let opts = lastConstructorOptions<VersionLocale>(Espresso);
      expect(opts.version).toBe('14');
      expect(opts.locale).toBe('fr_FR');

      await program.parseAsync([
        'node',
        'cli',
        'xcuitest',
        'a.ipa',
        't.zip',
        '--device-version',
        '18.2',
        '--device-locale',
        'DE',
      ]);
      opts = lastConstructorOptions<VersionLocale>(XCUITest);
      expect(opts.version).toBe('18.2');
      expect(opts.locale).toBe('DE');
    });

    test('aliases stay out of --help', () => {
      const maestro = program.commands.find((c) => c.name() === 'maestro');
      const help = maestro?.helpInformation() ?? '';
      expect(help).not.toContain('--device-version');
      expect(help).toContain('--deviceVersion');
    });
  });

  test('espresso command should accept async and quiet modes', async () => {
    mockGetCredentials.mockResolvedValue({ apiKey: 'test-api-key' });
    mockEspressoRun.mockResolvedValue({ success: true, runs: [] });

    await program.parseAsync([
      'node',
      'cli',
      'espresso',
      '--app',
      'app.apk',
      '--test-app',
      'test-app.apk',
      '--device',
      'Pixel 6',
      '--async',
      '--quiet',
    ]);

    expect(mockEspressoRun).toHaveBeenCalledTimes(1);
    const opts = lastConstructorOptions<{ async: boolean; quiet: boolean }>(
      Espresso,
    );
    expect(opts.async).toBe(true);
    expect(opts.quiet).toBe(true);
  });

  test('maestro command should call maestro.run() with positional arguments', async () => {
    mockGetCredentials.mockResolvedValue({ apiKey: 'test-api-key' });

    await program.parseAsync([
      'node',
      'cli',
      'maestro',
      'app.apk',
      './flows',
      '--device',
      'device-1',
    ]);

    expect(mockMaestroRun).toHaveBeenCalledTimes(1);
    const opts = lastConstructorOptions<{
      app: string;
      flows: string[];
      device?: string;
    }>(Maestro);
    expect(opts.app).toBe('app.apk');
    expect(opts.flows).toEqual(['./flows']);
    expect(opts.device).toBe('device-1');
  });

  test('maestro command should call maestro.run() with named options', async () => {
    mockGetCredentials.mockResolvedValue({ apiKey: 'test-api-key' });

    await program.parseAsync([
      'node',
      'cli',
      'maestro',
      '--app',
      'app.apk',
      '--device',
      'device-1',
      './flows',
    ]);

    expect(mockMaestroRun).toHaveBeenCalledTimes(1);
    const opts = lastConstructorOptions<{
      app: string;
      flows: string[];
      device?: string;
    }>(Maestro);
    expect(opts.app).toBe('app.apk');
    expect(opts.flows).toEqual(['./flows']);
    expect(opts.device).toBe('device-1');
  });

  test('maestro command should accept multiple flow paths', async () => {
    mockGetCredentials.mockResolvedValue({ apiKey: 'test-api-key' });

    await program.parseAsync([
      'node',
      'cli',
      'maestro',
      'app.apk',
      './flows1',
      './flows2',
      './flows3',
      '--device',
      'device-1',
    ]);

    expect(mockMaestroRun).toHaveBeenCalledTimes(1);
    const opts = lastConstructorOptions<{ flows: string[] }>(Maestro);
    expect(opts.flows).toEqual(['./flows1', './flows2', './flows3']);
  });

  test('maestro command should accept include-tags and exclude-tags', async () => {
    mockGetCredentials.mockResolvedValue({ apiKey: 'test-api-key' });

    await program.parseAsync([
      'node',
      'cli',
      'maestro',
      'app.apk',
      './flows',
      '--device',
      'device-1',
      '--include-tags',
      'smoke,regression',
      '--exclude-tags',
      'flaky',
    ]);

    expect(mockMaestroRun).toHaveBeenCalledTimes(1);
    const opts = lastConstructorOptions<{
      includeTags?: string[];
      excludeTags?: string[];
    }>(Maestro);
    expect(opts.includeTags).toEqual(['smoke', 'regression']);
    expect(opts.excludeTags).toEqual(['flaky']);
  });

  test('maestro command should accept --groups (parsed into array, surfaces in capabilities)', async () => {
    mockGetCredentials.mockResolvedValue({ apiKey: 'test-api-key' });

    await program.parseAsync([
      'node',
      'cli',
      'maestro',
      'app.apk',
      './flows',
      '--device',
      'device-1',
      '--groups',
      'smoke, critical , ,regression',
    ]);

    expect(mockMaestroRun).toHaveBeenCalledTimes(1);
    const opts = lastConstructorOptions<{ groups?: string[] }>(Maestro);
    // Empty entries from "a, ,b" and surrounding whitespace are stripped.
    expect(opts.groups).toEqual(['smoke', 'critical', 'regression']);
  });

  test('maestro command should work without --device (optional)', async () => {
    mockGetCredentials.mockResolvedValue({ apiKey: 'test-api-key' });

    await program.parseAsync(['node', 'cli', 'maestro', 'app.apk', './flows']);

    expect(mockMaestroRun).toHaveBeenCalledTimes(1);
    const opts = lastConstructorOptions<{
      app: string;
      flows: string[];
      device?: string;
    }>(Maestro);
    expect(opts.app).toBe('app.apk');
    expect(opts.flows).toEqual(['./flows']);
    expect(opts.device).toBeUndefined();
  });

  test('maestro command should accept repeated --other-app flags', async () => {
    mockGetCredentials.mockResolvedValue({ apiKey: 'test-api-key' });

    await program.parseAsync([
      'node',
      'cli',
      'maestro',
      '--app',
      'app.apk',
      '--other-app',
      'helper.apk',
      '--other-app',
      'mock.apk',
      './flows',
    ]);

    expect(mockMaestroRun).toHaveBeenCalledTimes(1);
    const opts = lastConstructorOptions<{ otherApps: string[] }>(Maestro);
    expect(opts.otherApps).toEqual(['helper.apk', 'mock.apk']);
  });

  test('maestro command should default otherApps to an empty array', async () => {
    mockGetCredentials.mockResolvedValue({ apiKey: 'test-api-key' });

    await program.parseAsync(['node', 'cli', 'maestro', 'app.apk', './flows']);

    expect(mockMaestroRun).toHaveBeenCalledTimes(1);
    const opts = lastConstructorOptions<{ otherApps: string[] }>(Maestro);
    expect(opts.otherApps).toEqual([]);
  });

  test('maestro command should reject more than 4 --other-app entries', async () => {
    mockGetCredentials.mockResolvedValue({ apiKey: 'test-api-key' });

    await program.parseAsync([
      'node',
      'cli',
      'maestro',
      'app.apk',
      './flows',
      '--other-app',
      'a.apk',
      '--other-app',
      'b.apk',
      '--other-app',
      'c.apk',
      '--other-app',
      'd.apk',
      '--other-app',
      'e.apk',
    ]);

    expect(mockMaestroRun).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining(
        'Too many --other-app entries (5). Maximum is 4.',
      ),
    );
    process.exitCode = 0;
  });

  test('maestro command should accept --real-device flag', async () => {
    mockGetCredentials.mockResolvedValue({ apiKey: 'test-api-key' });

    await program.parseAsync([
      'node',
      'cli',
      'maestro',
      'app.apk',
      './flows',
      '--device',
      'Pixel 9',
      '--real-device',
    ]);

    expect(mockMaestroRun).toHaveBeenCalledTimes(1);
    const opts = lastConstructorOptions<{
      device?: string;
      realDevice: boolean;
    }>(Maestro);
    expect(opts.device).toBe('Pixel 9');
    expect(opts.realDevice).toBe(true);
  });

  test('maestro command should accept --google-play flag', async () => {
    mockGetCredentials.mockResolvedValue({ apiKey: 'test-api-key' });

    await program.parseAsync([
      'node',
      'cli',
      'maestro',
      'app.apk',
      './flows',
      '--device',
      'Pixel 9',
      '--google-play',
    ]);

    expect(mockMaestroRun).toHaveBeenCalledTimes(1);
    const opts = lastConstructorOptions<{
      device?: string;
      googlePlayStore?: boolean;
    }>(Maestro);
    expect(opts.device).toBe('Pixel 9');
    expect(opts.googlePlayStore).toBe(true);
  });

  test('maestro command should default googlePlayStore to false when --google-play omitted', async () => {
    mockGetCredentials.mockResolvedValue({ apiKey: 'test-api-key' });

    await program.parseAsync([
      'node',
      'cli',
      'maestro',
      'app.apk',
      './flows',
      '--device',
      'Pixel 9',
    ]);

    expect(mockMaestroRun).toHaveBeenCalledTimes(1);
    const opts = lastConstructorOptions<{
      googlePlayStore: boolean;
    }>(Maestro);
    expect(opts.googlePlayStore).toBe(false);
  });

  test('maestro command should parse --retry into MaestroOptions', async () => {
    mockGetCredentials.mockResolvedValue({ apiKey: 'test-api-key' });

    await program.parseAsync([
      'node',
      'cli',
      'maestro',
      'app.apk',
      './flows',
      '--device',
      'Pixel 9',
      '--retry',
      '2',
    ]);

    expect(mockMaestroRun).toHaveBeenCalledTimes(1);
    const opts = lastConstructorOptions<{ retry: number }>(Maestro);
    expect(opts.retry).toBe(2);
  });

  test('maestro command should default retry to 0 when --retry omitted', async () => {
    mockGetCredentials.mockResolvedValue({ apiKey: 'test-api-key' });

    await program.parseAsync([
      'node',
      'cli',
      'maestro',
      'app.apk',
      './flows',
      '--device',
      'Pixel 9',
    ]);

    expect(mockMaestroRun).toHaveBeenCalledTimes(1);
    const opts = lastConstructorOptions<{ retry: number }>(Maestro);
    expect(opts.retry).toBe(0);
  });

  test('espresso command should accept metadata options', async () => {
    mockGetCredentials.mockResolvedValue({ apiKey: 'test-api-key' });
    mockEspressoRun.mockResolvedValue({ success: true, runs: [] });

    await program.parseAsync([
      'node',
      'cli',
      'espresso',
      '--app',
      'app.apk',
      '--test-app',
      'test-app.apk',
      '--device',
      'Pixel 6',
      '--commit-sha',
      'abc123def456',
      '--pull-request-id',
      '42',
      '--repo-name',
      'my-app',
      '--repo-owner',
      'my-org',
    ]);

    expect(mockEspressoRun).toHaveBeenCalledTimes(1);
    const opts = lastConstructorOptions<{
      metadata?: {
        commitSha?: string;
        pullRequestId?: string;
        repoName?: string;
        repoOwner?: string;
      };
    }>(Espresso);
    expect(opts.metadata).toEqual({
      commitSha: 'abc123def456',
      pullRequestId: '42',
      repoName: 'my-app',
      repoOwner: 'my-org',
    });
  });

  test('maestro command should accept metadata options', async () => {
    mockGetCredentials.mockResolvedValue({ apiKey: 'test-api-key' });

    await program.parseAsync([
      'node',
      'cli',
      'maestro',
      'app.apk',
      './flows',
      '--device',
      'Pixel 6',
      '--commit-sha',
      'abc123def456',
      '--pull-request-id',
      '42',
      '--repo-name',
      'my-app',
      '--repo-owner',
      'my-org',
    ]);

    expect(mockMaestroRun).toHaveBeenCalledTimes(1);
    const opts = lastConstructorOptions<{
      metadata?: {
        commitSha?: string;
        pullRequestId?: string;
        repoName?: string;
        repoOwner?: string;
      };
    }>(Maestro);
    expect(opts.metadata).toEqual({
      commitSha: 'abc123def456',
      pullRequestId: '42',
      repoName: 'my-app',
      repoOwner: 'my-org',
    });
  });

  test('xcuitest command should accept metadata options', async () => {
    mockGetCredentials.mockResolvedValue({ apiKey: 'test-api-key' });

    await program.parseAsync([
      'node',
      'cli',
      'xcuitest',
      '--app',
      'app.ipa',
      '--test-app',
      'test-app.zip',
      '--device',
      'iPhone 15',
      '--commit-sha',
      'abc123def456',
      '--pull-request-id',
      '42',
      '--repo-name',
      'my-ios-app',
      '--repo-owner',
      'my-org',
    ]);

    expect(mockXCUITestRun).toHaveBeenCalledTimes(1);
    const opts = lastConstructorOptions<{
      metadata?: {
        commitSha?: string;
        pullRequestId?: string;
        repoName?: string;
        repoOwner?: string;
      };
    }>(XCUITest);
    expect(opts.metadata).toEqual({
      commitSha: 'abc123def456',
      pullRequestId: '42',
      repoName: 'my-ios-app',
      repoOwner: 'my-org',
    });
  });

  test.each([
    ['espresso', ['app.apk', 'test.apk'], Espresso],
    ['xcuitest', ['app.ipa', 'test.zip'], XCUITest],
  ])(
    '%s takes --branch, --pr-url, --metadata and the detected CI repository',
    async (command, files, provider) => {
      mockGetCredentials.mockResolvedValue({ apiKey: 'test-api-key' });
      (ciRepoMetadata as jest.Mock).mockReturnValueOnce({
        repoUrl: 'https://dev.azure.com/acme/mobile/_git/app',
        commitSha: 'b'.repeat(40),
        branch: 'develop',
      });

      await program.parseAsync([
        'node',
        'cli',
        command,
        ...files,
        '--branch',
        'release',
        '--pr-url',
        'https://dev.azure.com/acme/mobile/_git/app/pullrequest/7',
        '-m',
        'team=mobile',
      ]);

      expect(
        lastConstructorOptions<{ metadata?: Record<string, unknown> }>(provider)
          .metadata,
      ).toEqual({
        repoUrl: 'https://dev.azure.com/acme/mobile/_git/app',
        commitSha: 'b'.repeat(40),
        branch: 'release',
        pullRequestUrl:
          'https://dev.azure.com/acme/mobile/_git/app/pullrequest/7',
        custom: { team: 'mobile' },
      });
    },
  );

  test('xcuitest command should pass test selection, environment and launch arguments', async () => {
    mockGetCredentials.mockResolvedValue({ apiKey: 'test-api-key' });

    await program.parseAsync([
      'node',
      'cli',
      'xcuitest',
      'app.ipa',
      'test-app.zip',
      '--only-testing',
      'LoginTests,CartTests/testCheckout',
      '--only-testing',
      'ProfileTests',
      '--skip-testing',
      'LoginTests/testSlow',
      '--test-env',
      'API_URL=https://staging.example.com/?a=b',
      '--test-env',
      'RETRIES=2',
      // A value that starts with "-" needs the = form.
      '--test-arg=-verbose',
      '--app-env',
      'FEATURE_X=on',
      '--app-arg=-UITestMode',
      '--app-arg',
      'YES',
    ]);

    expect(mockXCUITestRun).toHaveBeenCalledTimes(1);
    const opts = lastConstructorOptions<{
      getXCUITestOptions: () => Record<string, unknown> | undefined;
    }>(XCUITest);
    expect(opts.getXCUITestOptions()).toEqual({
      onlyTesting: ['LoginTests', 'CartTests/testCheckout', 'ProfileTests'],
      skipTesting: ['LoginTests/testSlow'],
      testEnv: { API_URL: 'https://staging.example.com/?a=b', RETRIES: '2' },
      testArgs: ['-verbose'],
      appEnv: { FEATURE_X: 'on' },
      appArgs: ['-UITestMode', 'YES'],
    });
  });

  test('xcuitest command should call xcuitest.run() with valid options', async () => {
    mockGetCredentials.mockResolvedValue({ apiKey: 'test-api-key' });

    await program.parseAsync([
      'node',
      'cli',
      'xcuitest',
      '--app',
      'app.ipa',
      '--device',
      'device-1',
      '--test-app',
      'test-app.ipa',
    ]);

    expect(mockXCUITestRun).toHaveBeenCalledTimes(1);
    const opts = lastConstructorOptions<{
      app: string;
      testApp: string;
      device?: string;
    }>(XCUITest);
    expect(opts.app).toBe('app.ipa');
    expect(opts.testApp).toBe('test-app.ipa');
    expect(opts.device).toBe('device-1');
  });

  test('espresso command should handle missing credentials', async () => {
    mockGetCredentials.mockResolvedValue(null);

    const mockError = jest.fn();
    logger.error = mockError;

    await program.parseAsync([
      'node',
      'cli',
      'espresso',
      '--app',
      'app.apk',
      '--device',
      'Pixel 6',
      '--test-app',
      'test-app.apk',
    ]);

    expect(mockError).toHaveBeenCalledWith(
      'No TestingBot credentials found. Please authenticate using one of these methods:\n' +
        '  1. Run "testingbot login" to authenticate via browser (recommended)\n' +
        '  2. Use --api-key and --api-secret options\n' +
        '  3. Set TB_KEY and TB_SECRET (or TESTINGBOT_KEY and TESTINGBOT_SECRET) environment variables\n' +
        '  4. Create ~/.testingbot file with content: key:secret',
    );
  });

  test('maestro command should handle missing credentials', async () => {
    mockGetCredentials.mockResolvedValue(null);

    const mockError = jest.fn();
    logger.error = mockError;

    await program.parseAsync([
      'node',
      'cli',
      'maestro',
      'app.apk',
      './flows',
      '--device',
      'device-1',
    ]);

    expect(mockError).toHaveBeenCalledWith(
      'No TestingBot credentials found. Please authenticate using one of these methods:\n' +
        '  1. Run "testingbot login" to authenticate via browser (recommended)\n' +
        '  2. Use --api-key and --api-secret options\n' +
        '  3. Set TB_KEY and TB_SECRET (or TESTINGBOT_KEY and TESTINGBOT_SECRET) environment variables\n' +
        '  4. Create ~/.testingbot file with content: key:secret',
    );
  });

  test('xcuitest command should handle missing credentials', async () => {
    mockGetCredentials.mockResolvedValue(null);

    const mockError = jest.fn();
    logger.error = mockError;

    await program.parseAsync([
      'node',
      'cli',
      'xcuitest',
      '--app',
      'app.ipa',
      '--device',
      'device-1',
      '--test-app',
      'test-app.ipa',
    ]);

    expect(mockError).toHaveBeenCalledWith(
      'No TestingBot credentials found. Please authenticate using one of these methods:\n' +
        '  1. Run "testingbot login" to authenticate via browser (recommended)\n' +
        '  2. Use --api-key and --api-secret options\n' +
        '  3. Set TB_KEY and TB_SECRET (or TESTINGBOT_KEY and TESTINGBOT_SECRET) environment variables\n' +
        '  4. Create ~/.testingbot file with content: key:secret',
    );
  });

  test('espresso command should throw explicit error when app arg is missing', async () => {
    const mockError = jest.fn();
    logger.error = mockError;

    await program.parseAsync(['node', 'cli', 'espresso']);

    expect(mockError).toHaveBeenCalledWith(
      expect.stringContaining('Missing required argument:'),
    );
    expect(mockError).toHaveBeenCalledWith(expect.stringContaining('--app'));
    expect(mockError).toHaveBeenCalledWith(
      expect.stringContaining('--test-app'),
    );
    expect(Espresso.prototype.run).not.toHaveBeenCalled();
  });

  test('maestro command should throw explicit error when app arg is missing', async () => {
    const mockError = jest.fn();
    logger.error = mockError;

    await program.parseAsync(['node', 'cli', 'maestro']);

    expect(mockError).toHaveBeenCalledWith(
      expect.stringContaining('Missing required argument:'),
    );
    expect(Maestro.prototype.run).not.toHaveBeenCalled();
  });

  test('xcuitest command should throw explicit error when app arg is missing', async () => {
    const mockError = jest.fn();
    logger.error = mockError;

    await program.parseAsync(['node', 'cli', 'xcuitest']);

    expect(mockError).toHaveBeenCalledWith(
      expect.stringContaining('Missing required argument:'),
    );
    expect(XCUITest.prototype.run).not.toHaveBeenCalled();
  });

  test('espresso command should not construct provider when credentials are missing', async () => {
    mockGetCredentials.mockResolvedValue(null);
    const mockError = jest.fn();
    logger.error = mockError;

    await program.parseAsync([
      'node',
      'cli',
      'espresso',
      'app.apk',
      'test-app.apk',
    ]);

    // Preflight: run() must not fire if credentials are unresolved,
    // even though all required args are present.
    expect(Espresso.prototype.run).not.toHaveBeenCalled();
  });

  describe('exit codes and JSON output', () => {
    let stdoutSpy: jest.SpyInstance;
    let writeFileSpy: jest.SpyInstance;

    beforeEach(() => {
      mockGetCredentials.mockResolvedValue({ apiKey: 'test-api-key' });
      stdoutSpy = jest
        .spyOn(process.stdout, 'write')
        .mockImplementation(() => true);
      writeFileSpy = jest
        .spyOn(fs.promises, 'writeFile')
        .mockResolvedValue(undefined);
      jest.spyOn(fs.promises, 'mkdir').mockResolvedValue(undefined);
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    const parseStdoutJson = () => {
      expect(stdoutSpy).toHaveBeenCalledTimes(1);
      return JSON.parse(String(stdoutSpy.mock.calls[0][0])) as JsonOutput;
    };

    test.each([
      ['espresso', ['espresso', 'app.apk', 'test.apk']],
      ['maestro', ['maestro', 'app.apk', './flows']],
      ['xcuitest', ['xcuitest', 'app.ipa', 'test.ipa']],
    ])('%s exits 0 when tests pass', async (name, argv) => {
      const run = {
        espresso: mockEspressoRun,
        maestro: mockMaestroRun,
        xcuitest: mockXCUITestRun,
      }[name]!;
      run.mockResolvedValue({ success: true, outcome: 'passed', runs: [] });
      await program.parseAsync(['node', 'cli', ...argv]);
      expect(process.exitCode).toBe(0);
    });

    test.each([
      ['espresso', ['espresso', 'app.apk', 'test.apk']],
      ['maestro', ['maestro', 'app.apk', './flows']],
      ['xcuitest', ['xcuitest', 'app.ipa', 'test.ipa']],
    ])('%s exits 2 when tests fail', async (name, argv) => {
      const run = {
        espresso: mockEspressoRun,
        maestro: mockMaestroRun,
        xcuitest: mockXCUITestRun,
      }[name]!;
      run.mockResolvedValue({ success: false, outcome: 'failed', runs: [] });
      await program.parseAsync(['node', 'cli', ...argv]);
      expect(process.exitCode).toBe(2);
      // Without --json, stdout carries the summary card but no JSON document.
      const written = stdoutSpy.mock.calls.map((c) => String(c[0]));
      expect(written.some((w) => w.trimStart().startsWith('{'))).toBe(false);
    });

    test('exits 1 when the provider reports a CLI/infrastructure error', async () => {
      mockMaestroRun.mockResolvedValue({
        success: false,
        outcome: 'error',
        error: 'Upload failed',
        runs: [],
      });
      await program.parseAsync([
        'node',
        'cli',
        'maestro',
        'app.apk',
        './flows',
      ]);
      expect(process.exitCode).toBe(1);
    });

    test('exits 1 when run() throws', async () => {
      mockMaestroRun.mockRejectedValue(new Error('network down'));
      await program.parseAsync([
        'node',
        'cli',
        'maestro',
        'app.apk',
        './flows',
      ]);
      expect(process.exitCode).toBe(1);
      expect(logger.error).toHaveBeenCalledWith('Maestro error: network down');
    });

    test('--json prints one JSON document on stdout, forces quiet and exits 2 on failure', async () => {
      mockMaestroRun.mockResolvedValue({
        success: false,
        outcome: 'failed',
        runs: [],
      });
      await program.parseAsync([
        'node',
        'cli',
        'maestro',
        'app.apk',
        './flows',
        '--json',
      ]);
      const output = parseStdoutJson();
      expect(output).toMatchObject({
        provider: 'maestro',
        outcome: 'failed',
        success: false,
        appId: 1234,
      });
      expect(lastConstructorOptions<{ quiet: boolean }>(Maestro).quiet).toBe(
        true,
      );
      expect(process.exitCode).toBe(2);
      expect(writeFileSpy).not.toHaveBeenCalled();
    });

    test('--json still emits a JSON document when run() throws', async () => {
      mockMaestroRun.mockRejectedValue(new Error('network down'));
      await program.parseAsync([
        'node',
        'cli',
        'maestro',
        'app.apk',
        './flows',
        '--json',
      ]);
      expect(parseStdoutJson()).toEqual({
        provider: 'maestro',
        outcome: 'error',
        success: false,
        error: 'network down',
        runs: [],
      });
      expect(process.exitCode).toBe(1);
    });

    test('--json-file writes <appId>_testingbot.json and exits 0 on test failure', async () => {
      mockMaestroRun.mockResolvedValue({
        success: false,
        outcome: 'failed',
        runs: [],
      });
      await program.parseAsync([
        'node',
        'cli',
        'maestro',
        'app.apk',
        './flows',
        '--json-file',
      ]);
      expect(writeFileSpy).toHaveBeenCalledTimes(1);
      expect(String(writeFileSpy.mock.calls[0][0])).toMatch(
        /1234_testingbot\.json$/,
      );
      expect(JSON.parse(String(writeFileSpy.mock.calls[0][1]))).toMatchObject({
        outcome: 'failed',
      });
      expect(stdoutSpy).not.toHaveBeenCalled();
      expect(lastConstructorOptions<{ quiet: boolean }>(Maestro).quiet).toBe(
        true,
      );
      expect(process.exitCode).toBe(0);
    });

    test('--json-file still exits 1 on CLI errors', async () => {
      mockMaestroRun.mockRejectedValue(new Error('network down'));
      await program.parseAsync([
        'node',
        'cli',
        'maestro',
        'app.apk',
        './flows',
        '--json-file',
      ]);
      expect(writeFileSpy).toHaveBeenCalledTimes(1);
      expect(process.exitCode).toBe(1);
    });

    test('--json-file-name sets the output path', async () => {
      mockEspressoRun.mockResolvedValue({
        success: true,
        outcome: 'passed',
        runs: [],
      });
      await program.parseAsync([
        'node',
        'cli',
        'espresso',
        'app.apk',
        'test.apk',
        '--json-file',
        '--json-file-name',
        'out/results.json',
      ]);
      expect(String(writeFileSpy.mock.calls[0][0])).toMatch(
        /out[\\/]results\.json$/,
      );
      expect(process.exitCode).toBe(0);
    });

    test('--json-file-name without --json-file is rejected before running', async () => {
      await program.parseAsync([
        'node',
        'cli',
        'xcuitest',
        'app.ipa',
        'test.ipa',
        '--json-file-name',
        'out.json',
      ]);
      expect(mockXCUITestRun).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalledWith(
        expect.stringContaining('--json-file-name requires --json-file'),
      );
      expect(process.exitCode).toBe(1);
    });
  });

  describe('status, artifacts and list commands', () => {
    let mockStatus: jest.Mock;
    let mockArtifacts: jest.Mock;
    let mockListProjects: jest.Mock;
    let stdoutSpy: jest.SpyInstance;
    let consoleSpy: jest.SpyInstance;

    beforeEach(() => {
      mockGetCredentials.mockResolvedValue({ apiKey: 'test-api-key' });
      mockStatus = jest.fn();
      mockArtifacts = jest.fn();
      mockListProjects = jest.fn();
      Maestro.prototype.status = mockStatus;
      Maestro.prototype.artifacts = mockArtifacts;
      Maestro.prototype.listProjects = mockListProjects;
      stdoutSpy = jest
        .spyOn(process.stdout, 'write')
        .mockImplementation(() => true);
      consoleSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    test('status queries the project and exits 0 when it passed', async () => {
      mockStatus.mockResolvedValue({
        success: true,
        outcome: 'passed',
        runs: [],
      });
      await program.parseAsync(['node', 'cli', 'status', '--id', '1234']);
      expect(mockStatus).toHaveBeenCalledWith(1234, { wait: undefined });
      expect(process.exitCode).toBe(0);
    });

    test('status exits 2 when the project failed and 0 while still running', async () => {
      mockStatus.mockResolvedValue({
        success: false,
        outcome: 'failed',
        runs: [],
      });
      await program.parseAsync(['node', 'cli', 'status', '--id', '1234']);
      expect(process.exitCode).toBe(2);

      process.exitCode = 0;
      mockStatus.mockResolvedValue({
        success: false,
        outcome: 'running',
        runs: [],
      });
      await program.parseAsync(['node', 'cli', 'status', '--id', '1234']);
      expect(process.exitCode).toBe(0);
    });

    test('status --wait passes wait and forwards quiet', async () => {
      mockStatus.mockResolvedValue({
        success: true,
        outcome: 'passed',
        runs: [],
      });
      await program.parseAsync([
        'node',
        'cli',
        'status',
        '--id',
        '1234',
        '--wait',
        '--quiet',
      ]);
      expect(mockStatus).toHaveBeenCalledWith(1234, { wait: true });
      expect(lastConstructorOptions<{ quiet: boolean }>(Maestro).quiet).toBe(
        true,
      );
    });

    test('status --json prints the document and moves logs off stdout', async () => {
      mockStatus.mockResolvedValue({
        success: false,
        outcome: 'running',
        runs: [],
      });
      await program.parseAsync([
        'node',
        'cli',
        'status',
        '--id',
        '1234',
        '--json',
      ]);
      expect(JSON.parse(String(stdoutSpy.mock.calls[0][0]))).toMatchObject({
        provider: 'maestro',
        outcome: 'running',
      });
      expect(lastConstructorOptions<{ quiet: boolean }>(Maestro).quiet).toBe(
        true,
      );
      expect(process.exitCode).toBe(0);
    });

    test('status rejects a non-numeric project id with usage help', async () => {
      const stderrSpy = jest
        .spyOn(process.stderr, 'write')
        .mockImplementation(() => true);
      await expect(
        program.parseAsync(['node', 'cli', 'status', '--id', 'abc']),
      ).rejects.toThrow('process.exit called with code: 1');
      expect(mockStatus).not.toHaveBeenCalled();
      expect(stderrSpy.mock.calls.map((c) => String(c[0])).join('')).toContain(
        'expected a positive integer',
      );
    });

    test('status requires --id', async () => {
      await expect(
        program.parseAsync(['node', 'cli', 'status']),
      ).rejects.toThrow('process.exit called with code: 1');
      expect(mockStatus).not.toHaveBeenCalled();
    });

    test('status exits 1 without credentials', async () => {
      mockGetCredentials.mockResolvedValue(null);
      await program.parseAsync(['node', 'cli', 'status', '--id', '1234']);
      expect(mockStatus).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalledWith(
        expect.stringContaining('No TestingBot credentials found'),
      );
      expect(process.exitCode).toBe(1);
    });

    test('rerun forwards run and flow selection and exits 2 on failure', async () => {
      const mockRerun = jest
        .fn()
        .mockResolvedValue({ success: false, outcome: 'failed', runs: [] });
      Maestro.prototype.rerun = mockRerun;
      await program.parseAsync([
        'node',
        'cli',
        'rerun',
        '--id',
        '1234',
        '--run',
        '10,20',
        '--flow',
        'login.yaml',
        '--flow',
        'checkout',
        '--async',
      ]);
      expect(mockRerun).toHaveBeenCalledWith(1234, {
        runIds: [10, 20],
        flows: ['login.yaml', 'checkout'],
      });
      expect(lastConstructorOptions<{ async: boolean }>(Maestro).async).toBe(
        true,
      );
      expect(process.exitCode).toBe(2);
    });

    test('rerun without selection re-runs failed flows and exits 0 on pass', async () => {
      const mockRerun = jest
        .fn()
        .mockResolvedValue({ success: true, outcome: 'passed', runs: [] });
      Maestro.prototype.rerun = mockRerun;
      await program.parseAsync(['node', 'cli', 'rerun', '--id', '1234']);
      expect(mockRerun).toHaveBeenCalledWith(1234, {
        runIds: [],
        flows: undefined,
      });
      expect(process.exitCode).toBe(0);
    });

    test('rerun rejects a non-numeric run id and --report without a dir', async () => {
      const mockRerun = jest.fn();
      Maestro.prototype.rerun = mockRerun;
      await program.parseAsync([
        'node',
        'cli',
        'rerun',
        '--id',
        '1234',
        '--run',
        'abc',
      ]);
      expect(process.exitCode).toBe(1);
      process.exitCode = 0;
      await program.parseAsync([
        'node',
        'cli',
        'rerun',
        '--id',
        '1234',
        '--report',
        'junit',
      ]);
      expect(process.exitCode).toBe(1);
      expect(mockRerun).not.toHaveBeenCalled();
    });

    test('artifacts forwards report and artifact options', async () => {
      mockArtifacts.mockResolvedValue({
        success: true,
        outcome: 'passed',
        runs: [],
      });
      await program.parseAsync([
        'node',
        'cli',
        'artifacts',
        '--id',
        '1234',
        '--report',
        'JUNIT',
        '--report-output-dir',
        './reports',
        '--download-artifacts',
        'failed',
        '--artifacts-output-dir',
        './out',
      ]);
      expect(mockArtifacts).toHaveBeenCalledWith(1234, {
        runIds: [],
        flows: undefined,
      });
      const opts = lastConstructorOptions<{
        report?: string;
        reportOutputDir?: string;
        downloadArtifacts?: string;
        artifactsOutputDir?: string;
      }>(Maestro);
      expect(opts.report).toBe('junit');
      expect(opts.reportOutputDir).toBe('./reports');
      expect(opts.downloadArtifacts).toBe('failed');
      expect(opts.artifactsOutputDir).toBe('./out');
      expect(process.exitCode).toBe(0);
    });

    test('artifacts forwards --run and --flow selection', async () => {
      mockArtifacts.mockResolvedValue({
        success: true,
        outcome: 'passed',
        runs: [],
      });
      await program.parseAsync([
        'node',
        'cli',
        'artifacts',
        '--id',
        '1234',
        '--download-artifacts',
        '--run',
        '11,12',
        '--flow',
        'login.yaml',
        '--flow',
        'checkout',
        '--maestro-output',
      ]);
      expect(mockArtifacts).toHaveBeenCalledWith(1234, {
        runIds: [11, 12],
        flows: ['login.yaml', 'checkout'],
      });
      expect(
        lastConstructorOptions<{ maestroOutput?: boolean }>(Maestro)
          .maestroOutput,
      ).toBe(true);
      expect(process.exitCode).toBe(0);
    });

    test('artifacts rejects a --run that is not a run ID', async () => {
      await program.parseAsync([
        'node',
        'cli',
        'artifacts',
        '--id',
        '1234',
        '--download-artifacts',
        '--run',
        'abc',
      ]);
      expect(process.exitCode).toBe(1);
      expect(mockArtifacts).not.toHaveBeenCalled();
    });

    test('artifacts defaults --download-artifacts to all and exits 1 on error', async () => {
      mockArtifacts.mockResolvedValue({
        success: false,
        outcome: 'error',
        error: 'still running',
        runs: [],
      });
      await program.parseAsync([
        'node',
        'cli',
        'artifacts',
        '--id',
        '1234',
        '--download-artifacts',
      ]);
      expect(
        lastConstructorOptions<{ downloadArtifacts?: string }>(Maestro)
          .downloadArtifacts,
      ).toBe('all');
      expect(process.exitCode).toBe(1);
    });

    test('list prints a table and passes pagination through', async () => {
      mockListProjects.mockResolvedValue({
        data: [
          {
            id: 42,
            name: 'nightly',
            created_at: '2026-09-01T10:00:00Z',
            updated_at: '2026-09-01T10:05:00Z',
            completed: true,
            app: { bundle_id: 'com.example', app_version: '1.0' },
            flows: [{ id: 1, name: 'login' }],
            runs: [7, 8],
          },
        ],
        meta: { offset: 5, count: 1, total: 20 },
      });
      await program.parseAsync([
        'node',
        'cli',
        'list',
        '--count',
        '1',
        '--offset',
        '5',
      ]);
      expect(mockListProjects).toHaveBeenCalledWith({ count: 1, offset: 5 });
      const printed = consoleSpy.mock.calls.map((c) => String(c[0])).join('\n');
      expect(printed).toContain('42');
      expect(printed).toContain('nightly');
      expect(printed).toContain('completed');
      expect(printed).toContain('Showing 6-6 of 20');
      expect(lastConstructorOptions<{ quiet: boolean }>(Maestro).quiet).toBe(
        true,
      );
      expect(process.exitCode).toBe(0);
    });

    test('list --json emits projects with dashboard urls', async () => {
      mockListProjects.mockResolvedValue({
        data: [
          {
            id: 42,
            name: 'nightly',
            created_at: '2026-09-01T10:00:00Z',
            updated_at: '2026-09-01T10:05:00Z',
            completed: false,
            flows: [],
            runs: [],
          },
        ],
        meta: { offset: 0, count: 10, total: 1 },
      });
      await program.parseAsync(['node', 'cli', 'list', '--json']);
      expect(mockListProjects).toHaveBeenCalledWith({
        count: undefined,
        offset: undefined,
      });
      const output = JSON.parse(String(stdoutSpy.mock.calls[0][0]));
      expect(output).toEqual({
        provider: 'maestro',
        meta: { offset: 0, count: 10, total: 1 },
        projects: [
          {
            id: 42,
            name: 'nightly',
            completed: false,
            createdAt: '2026-09-01T10:00:00Z',
            runs: [],
            flows: [],
            url: 'https://testingbot.com/members/maestro/42',
          },
        ],
      });
      expect(consoleSpy).not.toHaveBeenCalled();
      expect(process.exitCode).toBe(0);
    });

    test('list exits 1 and emits an error document when the API fails', async () => {
      mockListProjects.mockRejectedValue(new Error('boom'));
      await program.parseAsync(['node', 'cli', 'list', '--json']);
      expect(JSON.parse(String(stdoutSpy.mock.calls[0][0]))).toMatchObject({
        outcome: 'error',
        error: 'boom',
      });
      expect(process.exitCode).toBe(1);
    });
  });

  describe('upload command and --app-binary-id', () => {
    let mockUploadOnly: jest.Mock;
    let stdoutSpy: jest.SpyInstance;

    beforeEach(() => {
      mockGetCredentials.mockResolvedValue({ apiKey: 'test-api-key' });
      mockUploadOnly = jest.fn();
      Maestro.prototype.uploadOnly = mockUploadOnly;
      stdoutSpy = jest
        .spyOn(process.stdout, 'write')
        .mockImplementation(() => true);
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    test('upload stores the app and prints the reusable project id', async () => {
      mockUploadOnly.mockResolvedValue({ success: true, appId: 4321 });
      await program.parseAsync(['node', 'cli', 'upload', 'app.apk']);
      expect(mockUploadOnly).toHaveBeenCalledTimes(1);
      const opts = lastConstructorOptions<{
        app: string;
        flows: string[];
        ignoreChecksumCheck: boolean;
      }>(Maestro);
      expect(opts.app).toBe('app.apk');
      expect(opts.flows).toEqual([]);
      expect(opts.ignoreChecksumCheck).toBe(false);
      expect(logger.info).toHaveBeenCalledWith(
        expect.stringContaining('Project ID: 4321'),
      );
      expect(logger.info).toHaveBeenCalledWith(
        expect.stringContaining('--app-binary-id 4321'),
      );
      expect(process.exitCode).toBe(0);
    });

    test('upload --json emits the project id and url', async () => {
      mockUploadOnly.mockResolvedValue({ success: true, appId: 4321 });
      await program.parseAsync([
        'node',
        'cli',
        'upload',
        'app.apk',
        '--ignore-checksum-check',
        '--json',
      ]);
      expect(
        lastConstructorOptions<{
          ignoreChecksumCheck: boolean;
          quiet: boolean;
        }>(Maestro),
      ).toMatchObject({ ignoreChecksumCheck: true, quiet: true });
      expect(JSON.parse(String(stdoutSpy.mock.calls[0][0]))).toEqual({
        provider: 'maestro',
        appId: 4321,
        file: 'app.apk',
        url: 'https://testingbot.com/members/maestro/4321',
      });
      expect(process.exitCode).toBe(0);
    });

    test('upload exits 1 when the provider reports a failure', async () => {
      mockUploadOnly.mockResolvedValue({ success: false, error: 'bad app' });
      await program.parseAsync(['node', 'cli', 'upload', 'app.apk', '--json']);
      expect(JSON.parse(String(stdoutSpy.mock.calls[0][0]))).toMatchObject({
        outcome: 'error',
        error: 'bad app',
      });
      expect(process.exitCode).toBe(1);
    });

    test('upload requires an app file argument', async () => {
      await expect(
        program.parseAsync(['node', 'cli', 'upload']),
      ).rejects.toThrow('process.exit called with code: 1');
      expect(mockUploadOnly).not.toHaveBeenCalled();
    });

    test('maestro --app-binary-id treats every positional as a flow', async () => {
      mockMaestroRun.mockResolvedValue({
        success: true,
        outcome: 'passed',
        runs: [],
      });
      await program.parseAsync([
        'node',
        'cli',
        'maestro',
        '--app-binary-id',
        '4321',
        './flows',
        './more',
      ]);
      const opts = lastConstructorOptions<{
        app: string;
        flows: string[];
        appBinaryId?: number;
      }>(Maestro);
      expect(opts.appBinaryId).toBe(4321);
      expect(opts.app).toBe('');
      expect(opts.flows).toEqual(['./flows', './more']);
      expect(mockMaestroRun).toHaveBeenCalledTimes(1);
    });

    test('maestro --app-binary-id still requires flows', async () => {
      await program.parseAsync([
        'node',
        'cli',
        'maestro',
        '--app-binary-id',
        '4321',
      ]);
      expect(mockMaestroRun).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalledWith(
        expect.stringContaining('<flows...>'),
      );
      expect(process.exitCode).toBe(1);
    });

    test('maestro --app-binary-id rejects a non-numeric id', async () => {
      jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
      await expect(
        program.parseAsync([
          'node',
          'cli',
          'maestro',
          '--app-binary-id',
          'abc',
          './flows',
        ]),
      ).rejects.toThrow('process.exit called with code: 1');
      expect(mockMaestroRun).not.toHaveBeenCalled();
    });
  });

  describe('drop-in flags: metadata, exclude-flows, Maestro Cloud aliases', () => {
    beforeEach(() => {
      mockGetCredentials.mockResolvedValue({ apiKey: 'test-api-key' });
      mockMaestroRun.mockResolvedValue({
        success: true,
        outcome: 'passed',
        runs: [],
      });
    });

    type Opts = {
      metadata?: Record<string, unknown>;
      excludeFlows?: string[];
      env?: Record<string, string>;
      secretEnv?: Record<string, string>;
      app: string;
      flows: string[];
      device?: string;
      platformName?: string;
      version?: string;
      report?: string;
      reportOutputDir?: string;
      name?: string;
    };

    test('--branch, --pr-url and --metadata land in run metadata', async () => {
      await program.parseAsync([
        'node',
        'cli',
        'maestro',
        'app.apk',
        './flows',
        '--branch',
        'main',
        '--pr-url',
        'https://github.com/o/r/pull/7',
        '--commit-sha',
        'abc',
        '-m',
        'team=mobile',
        '--metadata',
        'env=staging=eu',
      ]);
      expect(lastConstructorOptions<Opts>(Maestro).metadata).toEqual({
        commitSha: 'abc',
        pullRequestUrl: 'https://github.com/o/r/pull/7',
        branch: 'main',
        custom: { team: 'mobile', env: 'staging=eu' },
      });
    });

    test.each([
      [[], undefined],
      [['--disable-animations'], true],
      [['--no-disable-animations'], false],
    ])('%j sets disableAnimations to %s', async (flags, expected) => {
      await program.parseAsync([
        'node',
        'cli',
        'maestro',
        'app.apk',
        './flows',
        ...(flags as string[]),
      ]);
      expect(lastConstructorOptions<Opts>(Maestro).disableAnimations).toBe(
        expected,
      );
    });

    test('-e lands in env and --secret-env in secretEnv', async () => {
      await program.parseAsync([
        'node',
        'cli',
        'maestro',
        'app.apk',
        './flows',
        '-e',
        'API_URL=https://staging.example.com',
        '--secret-env',
        'API_KEY=s3cretValue123',
      ]);
      const opts = lastConstructorOptions<Opts>(Maestro);
      expect(opts.env).toEqual({ API_URL: 'https://staging.example.com' });
      expect(opts.secretEnv).toEqual({ API_KEY: 's3cretValue123' });
    });

    test('--secret-env is repeatable and keeps "=" inside the value', async () => {
      await program.parseAsync([
        'node',
        'cli',
        'maestro',
        'app.apk',
        './flows',
        '--secret-env',
        'API_KEY=s3cretValue123',
        '--secret-env',
        'TOKEN=abc==',
        '--secret-env',
        'CONNECTION=user=u;pass=p',
      ]);
      const opts = lastConstructorOptions<Opts>(Maestro);
      expect(opts.env).toBeUndefined();
      expect(opts.secretEnv).toEqual({
        API_KEY: 's3cretValue123',
        TOKEN: 'abc==',
        CONNECTION: 'user=u;pass=p',
      });
    });

    test('--env-file and --secret-env-file are read, and the flags win', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-env-'));
      fs.writeFileSync(path.join(dir, 'a.env'), 'A=file\nB=file\n');
      fs.writeFileSync(path.join(dir, 's.env'), 'TOKEN=secret\n');
      await program.parseAsync([
        'node',
        'cli',
        'maestro',
        'app.apk',
        './flows',
        '-e',
        'B=flag',
        '--env-file',
        path.join(dir, 'a.env'),
        '--secret-env-file',
        path.join(dir, 's.env'),
      ]);
      const opts = lastConstructorOptions<Opts>(Maestro);
      expect(opts.env).toEqual({ A: 'file', B: 'flag' });
      expect(opts.secretEnv).toEqual({ TOKEN: 'secret' });
      fs.rmSync(dir, { recursive: true, force: true });
    });

    test('neither env nor secretEnv is set when the flags are absent', async () => {
      await program.parseAsync([
        'node',
        'cli',
        'maestro',
        'app.apk',
        './flows',
      ]);
      const opts = lastConstructorOptions<Opts>(Maestro);
      expect(opts.env).toBeUndefined();
      expect(opts.secretEnv).toBeUndefined();
    });

    test('a key given to both -e and --secret-env is rejected before any request', async () => {
      await program.parseAsync([
        'node',
        'cli',
        'maestro',
        'app.apk',
        './flows',
        '-e',
        'API_KEY=plain',
        '--secret-env',
        'API_KEY=s3cretValue123',
      ]);
      expect(mockMaestroRun).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalledWith(
        expect.stringContaining(
          'Environment variable "API_KEY" was given to both --env and --secret-env',
        ),
      );
      expect(logger.error).not.toHaveBeenCalledWith(
        expect.stringContaining('s3cretValue123'),
      );
      expect(process.exitCode).toBe(1);
    });

    test('--check-name lands in custom metadata', async () => {
      await program.parseAsync([
        'node',
        'cli',
        'maestro',
        'app.apk',
        './flows',
        '--check-name',
        ' iOS ',
      ]);
      expect(lastConstructorOptions<Opts>(Maestro).metadata).toEqual({
        custom: { checkName: 'iOS' },
      });
    });

    test('metadata is omitted entirely when no CI flag is given', async () => {
      await program.parseAsync([
        'node',
        'cli',
        'maestro',
        'app.apk',
        './flows',
      ]);
      expect(lastConstructorOptions<Opts>(Maestro).metadata).toBeUndefined();
    });

    test('--metadata without KEY=VALUE is rejected', async () => {
      await program.parseAsync([
        'node',
        'cli',
        'maestro',
        'app.apk',
        './flows',
        '-m',
        'novalue',
      ]);
      expect(mockMaestroRun).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalledWith(
        expect.stringContaining('Invalid --metadata entry "novalue"'),
      );
      expect(process.exitCode).toBe(1);
    });

    test('--exclude-flows accepts comma-separated and repeated values', async () => {
      await program.parseAsync([
        'node',
        'cli',
        'maestro',
        'app.apk',
        './flows',
        '--exclude-flows',
        'a.yaml, ./wip',
        '--exclude-flows',
        '**/slow-*.yaml',
      ]);
      expect(lastConstructorOptions<Opts>(Maestro).excludeFlows).toEqual([
        'a.yaml',
        './wip',
        '**/slow-*.yaml',
      ]);
    });

    test('--report allure is accepted', async () => {
      await program.parseAsync([
        'node',
        'cli',
        'maestro',
        'app.apk',
        './flows',
        '--report',
        'ALLURE',
        '--report-output-dir',
        './reports',
      ]);
      expect(lastConstructorOptions<Opts>(Maestro).report).toBe('allure');
    });

    test('a maestro cloud command line runs unchanged via hidden aliases', async () => {
      await program.parseAsync([
        'node',
        'cli',
        'maestro',
        '--apiKey',
        'k',
        '--app-file',
        'app.zip',
        '--flows',
        './flows,./smoke',
        '--device-model',
        'iPhone-17-Pro',
        '--device-os',
        'iOS-18-2',
        '--format',
        'JUNIT',
        '--output',
        'out/report.xml',
        '--test-suite-name',
        'nightly',
      ]);
      expect(mockGetCredentials).toHaveBeenCalledWith(
        expect.objectContaining({ apiKey: 'k' }),
      );
      const opts = lastConstructorOptions<Opts>(Maestro);
      expect(opts.app).toBe('app.zip');
      expect(opts.flows).toEqual(['./flows', './smoke']);
      expect(opts.device).toBe('iPhone 17 Pro');
      expect(opts.platformName).toBe('iOS');
      expect(opts.version).toBe('18.2');
      expect(opts.report).toBe('junit');
      expect(opts.reportOutputDir).toMatch(/[\\/]out$/);
      expect(opts.name).toBe('nightly');
    });

    test('--device-os android-34 maps the API level to Android 14', async () => {
      await program.parseAsync([
        'node',
        'cli',
        'maestro',
        'app.apk',
        './flows',
        '--device-os',
        'android-34',
      ]);
      const opts = lastConstructorOptions<Opts>(Maestro);
      expect(opts.platformName).toBe('Android');
      expect(opts.version).toBe('14');
    });

    test('canonical flags win over aliases', async () => {
      await program.parseAsync([
        'node',
        'cli',
        'maestro',
        '--app',
        'real.apk',
        '--app-file',
        'alias.apk',
        './flows',
        '--device',
        'Pixel 9',
        '--device-model',
        'pixel_7',
      ]);
      const opts = lastConstructorOptions<Opts>(Maestro);
      expect(opts.app).toBe('real.apk');
      expect(opts.device).toBe('Pixel 9');
    });

    test('--format NOOP means no report; other values are rejected', async () => {
      await program.parseAsync([
        'node',
        'cli',
        'maestro',
        'app.apk',
        './flows',
        '--format',
        'NOOP',
      ]);
      expect(lastConstructorOptions<Opts>(Maestro).report).toBeUndefined();

      await program.parseAsync([
        'node',
        'cli',
        'maestro',
        'app.apk',
        './flows',
        '--format',
        'PDF',
      ]);
      expect(logger.error).toHaveBeenCalledWith(
        expect.stringContaining('Invalid --format "PDF"'),
      );
      expect(process.exitCode).toBe(1);
    });

    test('aliases are hidden from help', () => {
      const maestroCmd = program.commands.find((c) => c.name() === 'maestro')!;
      const help = maestroCmd.helpInformation();
      expect(help).not.toContain('--app-file');
      expect(help).not.toContain('--device-os');
      expect(help).toContain('--exclude-flows');
      expect(help).toContain('--metadata');
    });
  });

  describe('short locale codes', () => {
    beforeEach(() => {
      mockGetCredentials.mockResolvedValue({ apiKey: 'test-api-key' });
      const done = { success: true, outcome: 'passed', runs: [] };
      mockMaestroRun.mockResolvedValue(done);
      mockEspressoRun.mockResolvedValue(done);
      mockXCUITestRun.mockResolvedValue(done);
    });
    type Opts = { locale?: string; language?: string };

    test('become language_REGION for Maestro and Espresso', async () => {
      await program.parseAsync([
        'node',
        'cli',
        'maestro',
        'app.apk',
        './flows',
        '--device-locale',
        'de',
      ]);
      expect(lastConstructorOptions<Opts>(Maestro).locale).toBe('de_DE');

      await program.parseAsync([
        'node',
        'cli',
        'espresso',
        'app.apk',
        'test.apk',
        '--locale',
        'fr-ca',
      ]);
      expect(lastConstructorOptions<Opts>(Espresso).locale).toBe('fr_CA');
    });

    test('become a region and a language for XCUITest', async () => {
      await program.parseAsync([
        'node',
        'cli',
        'xcuitest',
        'app.ipa',
        'test.zip',
        '--locale',
        'de_AT',
      ]);
      const opts = lastConstructorOptions<Opts>(XCUITest);
      expect(opts.locale).toBe('AT');
      expect(opts.language).toBe('de');

      await program.parseAsync([
        'node',
        'cli',
        'xcuitest',
        'app.ipa',
        'test.zip',
        '--locale',
        'de_AT',
        '--language',
        'en',
      ]);
      expect(lastConstructorOptions<Opts>(XCUITest).language).toBe('en');
    });
  });

  describe('--device-matrix', () => {
    beforeEach(() => {
      mockGetCredentials.mockResolvedValue({ apiKey: 'test-api-key' });
      mockMaestroRun.mockResolvedValue({
        success: true,
        outcome: 'passed',
        runs: [],
      });
    });

    type Opts = { deviceMatrix?: unknown; device?: string };

    test('parses comma-separated and repeated cells with version and real flag', async () => {
      await program.parseAsync([
        'node',
        'cli',
        'maestro',
        'app.apk',
        './flows',
        '--device-matrix',
        'Pixel 9:14, Samsung Galaxy S24:14:real',
        '--device-matrix',
        'Pixel 8',
        '--device-matrix',
        'Pixel 7:REAL',
      ]);
      expect(lastConstructorOptions<Opts>(Maestro).deviceMatrix).toEqual([
        { device: 'Pixel 9', version: '14' },
        { device: 'Samsung Galaxy S24', version: '14', realDevice: true },
        { device: 'Pixel 8' },
        { device: 'Pixel 7', realDevice: true },
      ]);
      expect(lastConstructorOptions<Opts>(Maestro).device).toBeUndefined();
    });

    test('is undefined when the flag is absent', async () => {
      await program.parseAsync([
        'node',
        'cli',
        'maestro',
        'app.apk',
        './flows',
      ]);
      expect(
        lastConstructorOptions<Opts>(Maestro).deviceMatrix,
      ).toBeUndefined();
    });

    test('rejects malformed cells', async () => {
      await program.parseAsync([
        'node',
        'cli',
        'maestro',
        'app.apk',
        './flows',
        '--device-matrix',
        'Pixel 9:14:extra:junk',
      ]);
      expect(mockMaestroRun).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalledWith(
        expect.stringContaining(
          'Invalid --device-matrix cell "Pixel 9:14:extra:junk"',
        ),
      );
      expect(process.exitCode).toBe(1);
    });
  });

  describe('--app-url and EAS metadata', () => {
    beforeEach(() => {
      mockGetCredentials.mockResolvedValue({ apiKey: 'test-api-key' });
      mockMaestroRun.mockResolvedValue({
        success: true,
        outcome: 'passed',
        runs: [],
      });
      delete process.env.EAS_BUILD;
      delete process.env.EAS_BUILD_ID;
      delete process.env.EAS_BUILD_PROFILE;
      delete process.env.EAS_BUILD_PLATFORM;
      delete process.env.EAS_BUILD_GIT_COMMIT_HASH;
    });

    type Opts = {
      app: string;
      appUrl?: string;
      flows: string[];
      metadata?: Record<string, unknown>;
    };

    test('maestro --app-url treats every positional as a flow', async () => {
      await program.parseAsync([
        'node',
        'cli',
        'maestro',
        '--app-url',
        'https://expo.dev/artifacts/build.tar.gz',
        './flows',
        './more',
      ]);
      const opts = lastConstructorOptions<Opts>(Maestro);
      expect(opts.appUrl).toBe('https://expo.dev/artifacts/build.tar.gz');
      expect(opts.app).toBe('');
      expect(opts.flows).toEqual(['./flows', './more']);
      expect(mockMaestroRun).toHaveBeenCalledTimes(1);
    });

    test('maestro --app-url still requires flows', async () => {
      await program.parseAsync([
        'node',
        'cli',
        'maestro',
        '--app-url',
        'https://x.test/app.apk',
      ]);
      expect(mockMaestroRun).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalledWith(
        expect.stringContaining('<flows...>'),
      );
      expect(process.exitCode).toBe(1);
    });

    test('upload accepts a URL argument', async () => {
      const mockUploadOnly = jest
        .fn()
        .mockResolvedValue({ success: true, appId: 9 });
      Maestro.prototype.uploadOnly = mockUploadOnly;
      await program.parseAsync([
        'node',
        'cli',
        'upload',
        'https://testingbot.com/appium/sample.apk',
      ]);
      const opts = lastConstructorOptions<Opts>(Maestro);
      expect(opts.app).toBe('');
      expect(opts.appUrl).toBe('https://testingbot.com/appium/sample.apk');
      expect(mockUploadOnly).toHaveBeenCalledTimes(1);
    });

    test('maestro --cancel-previous reaches the options', async () => {
      await program.parseAsync([
        'node',
        'cli',
        'maestro',
        'app.apk',
        './flows',
        '--cancel-previous',
      ]);
      expect(
        lastConstructorOptions<{ cancelPrevious?: boolean }>(Maestro)
          .cancelPrevious,
      ).toBe(true);
    });

    test('detected CI repository metadata fills in what flags leave out', async () => {
      (ciRepoMetadata as jest.Mock).mockReturnValueOnce({
        repoUrl: 'https://dev.azure.com/acme/mobile/_git/app',
        commitSha: 'b'.repeat(40),
        branch: 'develop',
        pullRequestId: '12',
        pullRequestUrl:
          'https://dev.azure.com/acme/mobile/_git/app/pullrequest/12',
      });
      await program.parseAsync([
        'node',
        'cli',
        'maestro',
        'app.apk',
        './flows',
        '--branch',
        'release',
        '--pull-request-id',
        '7',
      ]);
      expect(lastConstructorOptions<Opts>(Maestro).metadata).toEqual({
        repoUrl: 'https://dev.azure.com/acme/mobile/_git/app',
        commitSha: 'b'.repeat(40),
        branch: 'release',
        pullRequestId: '7',
      });
    });

    test('an explicit --repo-owner/--repo-name replaces the detected repository', async () => {
      (ciRepoMetadata as jest.Mock).mockReturnValueOnce({
        repoUrl: 'https://github.com/detected/repo',
        repoOwner: 'detected',
        repoName: 'repo',
      });
      await program.parseAsync([
        'node',
        'cli',
        'maestro',
        'app.apk',
        './flows',
        '--repo-owner',
        'acme',
        '--repo-name',
        'app',
      ]);
      expect(lastConstructorOptions<Opts>(Maestro).metadata).toEqual({
        repoOwner: 'acme',
        repoName: 'app',
      });
    });

    test('EAS Build env fills in the commit and build metadata', async () => {
      process.env.EAS_BUILD = 'true';
      process.env.EAS_BUILD_ID = 'b-123';
      process.env.EAS_BUILD_PROFILE = 'preview';
      process.env.EAS_BUILD_PLATFORM = 'ios';
      process.env.EAS_BUILD_GIT_COMMIT_HASH = 'a'.repeat(40);
      await program.parseAsync([
        'node',
        'cli',
        'maestro',
        'app.apk',
        './flows',
        '-m',
        'team=mobile',
      ]);
      expect(lastConstructorOptions<Opts>(Maestro).metadata).toEqual({
        commitSha: 'a'.repeat(40),
        custom: {
          easBuildId: 'b-123',
          easBuildProfile: 'preview',
          easBuildPlatform: 'ios',
          team: 'mobile',
        },
      });
    });

    test('explicit --commit-sha wins over the EAS commit', async () => {
      process.env.EAS_BUILD = 'true';
      process.env.EAS_BUILD_GIT_COMMIT_HASH = 'a'.repeat(40);
      await program.parseAsync([
        'node',
        'cli',
        'maestro',
        'app.apk',
        './flows',
        '--commit-sha',
        'b'.repeat(40),
      ]);
      expect(lastConstructorOptions<Opts>(Maestro).metadata?.commitSha).toBe(
        'b'.repeat(40),
      );
    });

    test('no EAS metadata outside EAS Build', async () => {
      await program.parseAsync([
        'node',
        'cli',
        'maestro',
        'app.apk',
        './flows',
      ]);
      expect(lastConstructorOptions<Opts>(Maestro).metadata).toBeUndefined();
    });
  });

  test('unknown command should show help', async () => {
    const exitSpy = jest
      .spyOn(process, 'exit')
      .mockImplementation((code?: string | number | null) => {
        throw new Error(`process.exit called with code: ${code}`);
      });

    await expect(
      program.parseAsync(['node', 'cli', 'unknown']),
    ).rejects.toThrow('process.exit called with code: 1');

    exitSpy.mockRestore();
  });

  describe('account commands', () => {
    let consoleSpy: jest.SpyInstance;
    let stdoutSpy: jest.SpyInstance;

    beforeEach(() => {
      process.exitCode = undefined;
      consoleSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
      stdoutSpy = jest
        .spyOn(process.stdout, 'write')
        .mockImplementation(() => true);
    });

    afterEach(() => {
      consoleSpy.mockRestore();
      stdoutSpy.mockRestore();
      process.exitCode = undefined;
    });

    test('logout removes the saved credentials', async () => {
      (account.removeSavedCredentials as jest.Mock).mockResolvedValue(true);
      await program.parseAsync(['node', 'cli', 'logout']);
      expect(account.removeSavedCredentials).toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith(
        expect.stringContaining('Removed'),
      );
      expect(process.exitCode).toBeUndefined();
    });

    test('whoami --json prints the account and the credential source', async () => {
      (Auth.resolveCredentials as jest.Mock).mockResolvedValue({
        credentials: new Credentials('my-key', 'my-secret'),
        source: 'env',
      });
      (account.fetchAccount as jest.Mock).mockResolvedValue({
        id: 7,
        name: 'Ada',
        concurrency: {},
      });
      await program.parseAsync(['node', 'cli', 'whoami', '--json']);
      const printed = JSON.parse(String(stdoutSpy.mock.calls[0][0]));
      expect(printed).toMatchObject({
        id: 7,
        key: 'my-key',
        credentialsFrom: 'env',
      });
      expect(JSON.stringify(printed)).not.toContain('my-secret');
    });

    test('whoami without credentials fails with the usual guidance', async () => {
      (Auth.resolveCredentials as jest.Mock).mockResolvedValue(null);
      mockGetCredentials.mockResolvedValue(null);
      await program.parseAsync(['node', 'cli', 'whoami']);
      expect(account.fetchAccount).not.toHaveBeenCalled();
      expect(process.exitCode).toBe(1);
    });

    test('devices passes framework and platform, and only asks for credentials with --real', async () => {
      (account.listDevices as jest.Mock).mockResolvedValue([
        {
          name: 'Pixel 9',
          platform: 'Android',
          versions: ['16.0'],
          type: 'phone',
          real: false,
        },
      ]);
      await program.parseAsync([
        'node',
        'cli',
        'devices',
        '--framework',
        'espresso',
        '--platform',
        'android',
      ]);
      expect(account.listDevices).toHaveBeenLastCalledWith({
        framework: 'espresso',
        platform: 'Android',
        real: false,
        credentials: undefined,
      });
      const printed = consoleSpy.mock.calls.map((c) => String(c[0])).join('\n');
      expect(printed).toContain('Pixel 9');
      expect(printed).toContain('--platform-version 16.0');
    });
  });
});
