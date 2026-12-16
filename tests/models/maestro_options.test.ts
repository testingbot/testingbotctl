import MaestroOptions from '../../src/models/maestro_options';

describe('MaestroOptions', () => {
  describe('constructor', () => {
    it('should create options with required fields only', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8');

      expect(options.app).toBe('app.apk');
      expect(options.flows).toEqual(['./flows']);
      expect(options.device).toBe('Pixel 8');
      expect(options.platformName).toBeUndefined();
      expect(options.version).toBeUndefined();
      expect(options.name).toBeUndefined();
      expect(options.orientation).toBeUndefined();
      expect(options.locale).toBeUndefined();
      expect(options.timeZone).toBeUndefined();
      expect(options.throttleNetwork).toBeUndefined();
      expect(options.geoCountryCode).toBeUndefined();
      expect(options.env).toBeUndefined();
      expect(options.maestroVersion).toBeUndefined();
      expect(options.quiet).toBe(false);
      expect(options.async).toBe(false);
    });

    it('should create options with all optional fields', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8', {
        includeTags: ['smoke'],
        excludeTags: ['flaky'],
        platformName: 'Android',
        version: '14',
        name: 'Test Run',
        orientation: 'LANDSCAPE',
        locale: 'de_DE',
        timeZone: 'Europe/Berlin',
        throttleNetwork: '3G',
        geoCountryCode: 'DE',
        env: { API_URL: 'https://api.example.com', API_KEY: 'secret' },
        maestroVersion: '2.0.10',
        groups: ['smoke', 'critical'],
        quiet: true,
        async: true,
      });

      expect(options.app).toBe('app.apk');
      expect(options.flows).toEqual(['./flows']);
      expect(options.device).toBe('Pixel 8');
      expect(options.includeTags).toEqual(['smoke']);
      expect(options.excludeTags).toEqual(['flaky']);
      expect(options.platformName).toBe('Android');
      expect(options.version).toBe('14');
      expect(options.name).toBe('Test Run');
      expect(options.orientation).toBe('LANDSCAPE');
      expect(options.locale).toBe('de_DE');
      expect(options.timeZone).toBe('Europe/Berlin');
      expect(options.throttleNetwork).toBe('3G');
      expect(options.geoCountryCode).toBe('DE');
      expect(options.env).toEqual({
        API_URL: 'https://api.example.com',
        API_KEY: 'secret',
      });
      expect(options.maestroVersion).toBe('2.0.10');
      expect(options.groups).toEqual(['smoke', 'critical']);
      expect(options.quiet).toBe(true);
      expect(options.async).toBe(true);
    });

    it('should default async to false when not specified', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8', {
        platformName: 'Android',
      });

      expect(options.async).toBe(false);
    });

    it('should accept multiple flow paths as an array', () => {
      const options = new MaestroOptions(
        'app.apk',
        ['./flows1', './flows2', './flows3'],
        'Pixel 8',
      );

      expect(options.flows).toEqual(['./flows1', './flows2', './flows3']);
    });

    it('should normalize single flow path to an array', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8');

      expect(options.flows).toEqual(['./flows']);
      expect(Array.isArray(options.flows)).toBe(true);
    });

    it('should default otherApps to an empty array when not provided', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8');

      expect(options.otherApps).toEqual([]);
    });

    it('should accept up to 4 otherApps', () => {
      const others = ['a.apk', 'b.apk', 'c.apk', 'd.apk'];
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8', {
        otherApps: others,
      });

      expect(options.otherApps).toEqual(others);
    });

    it('should throw when given more than 4 otherApps', () => {
      expect(
        () =>
          new MaestroOptions('app.apk', './flows', 'Pixel 8', {
            otherApps: ['a', 'b', 'c', 'd', 'e'],
          }),
      ).toThrow(/Too many other apps \(5\)\. Maximum is 4\./);
    });

    it('should default retry to 0 when not specified', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8');
      expect(options.retry).toBe(0);
    });

    it('should accept retry values between 0 and 2', () => {
      for (const retry of [0, 1, 2]) {
        const options = new MaestroOptions('app.apk', './flows', 'Pixel 8', {
          retry,
        });
        expect(options.retry).toBe(retry);
      }
    });

    it('should throw when retry exceeds the cap of 2', () => {
      expect(
        () => new MaestroOptions('app.apk', './flows', 'Pixel 8', { retry: 3 }),
      ).toThrow(
        /Invalid --retry value \(3\)\. It must be an integer between 0 and 2\./,
      );
    });

    it('should throw when retry is negative', () => {
      expect(
        () =>
          new MaestroOptions('app.apk', './flows', 'Pixel 8', { retry: -1 }),
      ).toThrow(/Invalid --retry value/);
    });
  });

  describe('getCapabilities', () => {
    it('should infer Android platform and wildcard device for .apk when not provided', () => {
      const options = new MaestroOptions('app.apk', './flows');
      const caps = options.getCapabilities();

      expect(caps).toEqual({
        deviceName: '*',
        platformName: 'Android',
      });
    });

    it('should infer Android platform and wildcard device for .apks when not provided', () => {
      const options = new MaestroOptions('app.apks', './flows');
      const caps = options.getCapabilities();

      expect(caps).toEqual({
        deviceName: '*',
        platformName: 'Android',
      });
    });

    it('should infer iOS platform and wildcard device for .ipa when not provided', () => {
      const options = new MaestroOptions('app.ipa', './flows');
      const caps = options.getCapabilities();

      expect(caps).toEqual({
        deviceName: '*',
        platformName: 'iOS',
        realDevice: 'true', // IPA files require real devices
      });
    });

    it('should infer iOS platform and wildcard device for .app when not provided', () => {
      const options = new MaestroOptions('app.app', './flows');
      const caps = options.getCapabilities();

      expect(caps).toEqual({
        deviceName: '*',
        platformName: 'iOS',
      });
    });

    it('should infer iOS platform and wildcard device for .zip when not provided', () => {
      const options = new MaestroOptions('app.zip', './flows');
      const caps = options.getCapabilities();

      expect(caps).toEqual({
        deviceName: '*',
        platformName: 'iOS',
      });
    });

    it('should infer platform but use provided device', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8');
      const caps = options.getCapabilities();

      expect(caps).toEqual({
        deviceName: 'Pixel 8',
        platformName: 'Android',
      });
    });

    it('should use provided platform but infer wildcard device', () => {
      const options = new MaestroOptions('app.apk', './flows', undefined, {
        platformName: 'iOS',
      });
      const caps = options.getCapabilities();

      expect(caps).toEqual({
        deviceName: '*',
        platformName: 'iOS',
      });
    });

    it('should use both provided device and platform', () => {
      const options = new MaestroOptions('app.apk', './flows', 'iPhone 15', {
        platformName: 'iOS',
      });
      const caps = options.getCapabilities();

      expect(caps).toEqual({
        deviceName: 'iPhone 15',
        platformName: 'iOS',
      });
    });

    it('should return all capabilities when provided', () => {
      const options = new MaestroOptions('app.ipa', './flows', 'iPhone 15', {
        platformName: 'iOS',
        version: '17.2',
        name: 'iOS Test',
        orientation: 'PORTRAIT',
        locale: 'en_GB',
        timeZone: 'Europe/London',
        throttleNetwork: 'Edge',
        geoCountryCode: 'GB',
      });
      const caps = options.getCapabilities();

      expect(caps).toEqual({
        deviceName: 'iPhone 15',
        platformName: 'iOS',
        version: '17.2',
        name: 'iOS Test',
        orientation: 'PORTRAIT',
        locale: 'en_GB',
        timeZone: 'Europe/London',
        throttle_network: 'Edge',
        'testingbot.geoCountryCode': 'GB',
        realDevice: 'true', // IPA files require real devices
      });
    });

    it('should only include defined capabilities', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 6', {
        platformName: 'Android',
        version: '13',
        // Other options not provided
      });
      const caps = options.getCapabilities();

      expect(caps).toEqual({
        deviceName: 'Pixel 6',
        platformName: 'Android',
        version: '13',
      });
      expect(caps).not.toHaveProperty('name');
      expect(caps).not.toHaveProperty('orientation');
      expect(caps).not.toHaveProperty('locale');
      expect(caps).not.toHaveProperty('timeZone');
      expect(caps).not.toHaveProperty('throttle_network');
      expect(caps).not.toHaveProperty('testingbot.geoCountryCode');
      expect(caps).not.toHaveProperty('tunnelIdentifier');
    });

    it('should include tunnelIdentifier in capabilities when set', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 6', {
        platformName: 'Android',
        tunnelIdentifier: 'my-tunnel',
      });
      const caps = options.getCapabilities();
      expect(caps.tunnelIdentifier).toBe('my-tunnel');
    });

    it('generates a tunnelIdentifier for --tunnel so the run uses that tunnel only', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 6', {
        platformName: 'Android',
        tunnel: true,
      });
      expect(options.getCapabilities().tunnelIdentifier).toMatch(
        /^maestro-testing-[0-9a-f]{8}$/,
      );
      expect(options.getCapabilities()).not.toHaveProperty('tunnel');
    });

    it('sends tunnel: false for --no-tunnel', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 6', {
        platformName: 'Android',
        tunnel: false,
      });
      const caps = options.getCapabilities();
      expect(caps.tunnel).toBe(false);
      expect(caps).not.toHaveProperty('tunnelIdentifier');
    });

    it('rejects --no-tunnel together with --tunnel-identifier', () => {
      expect(
        () =>
          new MaestroOptions('app.apk', './flows', 'Pixel 6', {
            platformName: 'Android',
            tunnel: false,
            tunnelIdentifier: 'staging',
          }),
      ).toThrow('--no-tunnel cannot be combined with --tunnel-identifier.');
    });

    it('should include groups in capabilities when set', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 6', {
        platformName: 'Android',
        groups: ['smoke', 'critical'],
      });
      const caps = options.getCapabilities();
      expect(caps.groups).toEqual(['smoke', 'critical']);
    });

    it('should omit groups from capabilities when not set', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 6', {
        platformName: 'Android',
      });
      const caps = options.getCapabilities();
      expect(caps).not.toHaveProperty('groups');
    });

    it('should omit groups from capabilities when empty array', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 6', {
        platformName: 'Android',
        groups: [],
      });
      const caps = options.getCapabilities();
      expect(caps).not.toHaveProperty('groups');
    });

    it('should not include includeTags and excludeTags in capabilities', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8', {
        includeTags: ['smoke', 'regression'],
        excludeTags: ['flaky'],
        platformName: 'Android',
      });
      const caps = options.getCapabilities();

      expect(caps).toEqual({
        deviceName: 'Pixel 8',
        platformName: 'Android',
      });
      expect(caps).not.toHaveProperty('includeTags');
      expect(caps).not.toHaveProperty('excludeTags');
    });

    it('should use detected platform when no platform provided', () => {
      const options = new MaestroOptions('app.zip', './flows');
      const caps = options.getCapabilities('Android');

      expect(caps).toEqual({
        deviceName: '*',
        platformName: 'Android',
      });
    });

    it('should prefer explicit platform over detected platform', () => {
      const options = new MaestroOptions('app.apk', './flows', undefined, {
        platformName: 'iOS',
      });
      const caps = options.getCapabilities('Android');

      expect(caps).toEqual({
        deviceName: '*',
        platformName: 'iOS',
      });
    });

    it('should fall back to extension when no platform provided and no detection', () => {
      const options = new MaestroOptions('app.apk', './flows');
      const caps = options.getCapabilities(undefined);

      expect(caps).toEqual({
        deviceName: '*',
        platformName: 'Android',
      });
    });
  });

  describe('getMaestroOptions', () => {
    it('should return undefined when no maestro options are set', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8');
      const maestroOpts = options.getMaestroOptions();

      expect(maestroOpts).toBeUndefined();
    });

    it('should return includeTags when set', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8', {
        includeTags: ['smoke', 'regression'],
      });
      const maestroOpts = options.getMaestroOptions();

      expect(maestroOpts).toEqual({
        includeTags: ['smoke', 'regression'],
      });
    });

    it('should return excludeTags when set', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8', {
        excludeTags: ['flaky'],
      });
      const maestroOpts = options.getMaestroOptions();

      expect(maestroOpts).toEqual({
        excludeTags: ['flaky'],
      });
    });

    it('should return env when set', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8', {
        env: {
          API_URL: 'https://api.example.com',
          API_KEY: 'secret123',
        },
      });
      const maestroOpts = options.getMaestroOptions();

      expect(maestroOpts).toEqual({
        env: {
          API_URL: 'https://api.example.com',
          API_KEY: 'secret123',
        },
      });
    });

    it('should return all maestro options when set', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8', {
        includeTags: ['smoke'],
        excludeTags: ['flaky'],
        env: {
          API_URL: 'https://staging.example.com',
          TEST_USER: 'testuser@example.com',
          TEST_PASSWORD: 'secret123',
        },
      });
      const maestroOpts = options.getMaestroOptions();

      expect(maestroOpts).toEqual({
        includeTags: ['smoke'],
        excludeTags: ['flaky'],
        env: {
          API_URL: 'https://staging.example.com',
          TEST_USER: 'testuser@example.com',
          TEST_PASSWORD: 'secret123',
        },
      });
    });

    it('should not include empty arrays', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8', {
        includeTags: [],
        excludeTags: [],
        env: { API_KEY: 'secret' },
      });
      const maestroOpts = options.getMaestroOptions();

      expect(maestroOpts).toEqual({
        env: { API_KEY: 'secret' },
      });
    });

    it('should not include empty env object', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8', {
        includeTags: ['smoke'],
        env: {},
      });
      const maestroOpts = options.getMaestroOptions();

      expect(maestroOpts).toEqual({
        includeTags: ['smoke'],
      });
    });

    it('should not include capabilities in maestro options', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8', {
        platformName: 'Android',
        version: '14',
        name: 'Test',
        includeTags: ['smoke'],
      });
      const maestroOpts = options.getMaestroOptions();

      expect(maestroOpts).toEqual({
        includeTags: ['smoke'],
      });
      expect(maestroOpts).not.toHaveProperty('platformName');
      expect(maestroOpts).not.toHaveProperty('version');
      expect(maestroOpts).not.toHaveProperty('name');
    });

    it('should return maestroVersion when set', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8', {
        maestroVersion: '2.0.10',
      });
      const maestroOpts = options.getMaestroOptions();

      expect(maestroOpts).toEqual({
        version: '2.0.10',
      });
    });

    it('should return maestroVersion along with other options', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8', {
        includeTags: ['smoke'],
        excludeTags: ['flaky'],
        env: { API_KEY: 'secret' },
        maestroVersion: '2.0.10',
      });
      const maestroOpts = options.getMaestroOptions();

      expect(maestroOpts).toEqual({
        includeTags: ['smoke'],
        excludeTags: ['flaky'],
        env: { API_KEY: 'secret' },
        version: '2.0.10',
      });
    });
  });

  describe('disableAnimations', () => {
    it('is omitted from getMaestroOptions when not given', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8');
      expect(options.disableAnimations).toBeUndefined();
      expect(options.getMaestroOptions()).toBeUndefined();
    });

    it.each([true, false])('is emitted as disableAnimations: %s', (value) => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8', {
        disableAnimations: value,
      });
      expect(options.getMaestroOptions()).toEqual({ disableAnimations: value });
    });
  });

  describe('secretEnv', () => {
    it('is undefined by default and omitted from getMaestroOptions', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8');
      expect(options.secretEnv).toBeUndefined();
      expect(options.secretEnvKeys).toEqual([]);
      expect(options.getMaestroOptions()).toBeUndefined();
    });

    it('is emitted as maestroOptions.secretEnv next to env', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8', {
        env: { API_URL: 'https://staging.example.com' },
        secretEnv: { API_KEY: 's3cretValue123' },
      });
      expect(options.secretEnv).toEqual({ API_KEY: 's3cretValue123' });
      expect(options.secretEnvKeys).toEqual(['API_KEY']);
      expect(options.getMaestroOptions()).toEqual({
        env: { API_URL: 'https://staging.example.com' },
        secretEnv: { API_KEY: 's3cretValue123' },
      });
    });

    it('keeps several secrets and values containing "="', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8', {
        secretEnv: {
          API_KEY: 's3cretValue123',
          TOKEN: 'abc==',
          CONNECTION: 'user=u;pass=p',
        },
      });
      expect(options.getMaestroOptions()).toEqual({
        secretEnv: {
          API_KEY: 's3cretValue123',
          TOKEN: 'abc==',
          CONNECTION: 'user=u;pass=p',
        },
      });
    });

    it('omits an empty secretEnv object', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8', {
        secretEnv: {},
      });
      expect(options.getMaestroOptions()).toBeUndefined();
    });

    it('rejects a key given to both env and secretEnv, naming the key', () => {
      expect(
        () =>
          new MaestroOptions('app.apk', './flows', 'Pixel 8', {
            env: { API_KEY: 'plain', API_URL: 'https://x' },
            secretEnv: { API_KEY: 's3cretValue123' },
          }),
      ).toThrow(
        'Environment variable "API_KEY" was given to both --env and --secret-env',
      );
    });

    it('names every duplicated key', () => {
      expect(
        () =>
          new MaestroOptions('app.apk', './flows', 'Pixel 8', {
            env: { A: '1', B: '2', C: '3' },
            secretEnv: { A: 'x', C: 'y' },
          }),
      ).toThrow('"A", "C"');
    });
  });

  describe('report options', () => {
    it('should have undefined report and reportOutputDir by default', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8');

      expect(options.report).toBeUndefined();
      expect(options.reportOutputDir).toBeUndefined();
    });

    it('should store report format when provided', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8', {
        report: 'junit',
      });

      expect(options.report).toBe('junit');
    });

    it('should store html report format', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8', {
        report: 'html',
      });

      expect(options.report).toBe('html');
    });

    it('should store reportOutputDir when provided', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8', {
        reportOutputDir: './reports',
      });

      expect(options.reportOutputDir).toBe('./reports');
    });

    it('should store both report and reportOutputDir', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8', {
        report: 'junit',
        reportOutputDir: '/path/to/reports',
      });

      expect(options.report).toBe('junit');
      expect(options.reportOutputDir).toBe('/path/to/reports');
    });
  });

  describe('realDevice option', () => {
    it('should have realDevice as false by default for APK files', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8');

      expect(options.realDevice).toBe(false);
    });

    it('should automatically enable realDevice for IPA files', () => {
      const options = new MaestroOptions('app.ipa', './flows', 'iPhone 15');

      // IPA files can only be tested on real iOS devices
      expect(options.realDevice).toBe(true);
    });

    it('should automatically enable realDevice for IPA files even without explicit option', () => {
      const options = new MaestroOptions('app.ipa', './flows', 'iPhone 15', {
        platformName: 'iOS',
        realDevice: false, // Even when explicitly set to false, IPA should force it to true
      });

      expect(options.realDevice).toBe(true);
    });

    it('should store realDevice when set to true', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8', {
        realDevice: true,
      });

      expect(options.realDevice).toBe(true);
    });

    it('should not include realDevice in capabilities when false', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8', {
        platformName: 'Android',
        realDevice: false,
      });
      const caps = options.getCapabilities();

      expect(caps).toEqual({
        deviceName: 'Pixel 8',
        platformName: 'Android',
      });
      expect(caps).not.toHaveProperty('realDevice');
    });

    it('should include realDevice as "true" string in capabilities when enabled', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8', {
        platformName: 'Android',
        realDevice: true,
      });
      const caps = options.getCapabilities();

      expect(caps).toEqual({
        deviceName: 'Pixel 8',
        platformName: 'Android',
        realDevice: 'true',
      });
    });

    it('should include realDevice along with other capabilities', () => {
      const options = new MaestroOptions('app.ipa', './flows', 'iPhone 15', {
        platformName: 'iOS',
        version: '17.2',
        name: 'Real Device Test',
        realDevice: true,
      });
      const caps = options.getCapabilities();

      expect(caps).toEqual({
        deviceName: 'iPhone 15',
        platformName: 'iOS',
        version: '17.2',
        name: 'Real Device Test',
        realDevice: 'true',
      });
    });
  });

  describe('googlePlayStore option', () => {
    it('should default to false when not specified', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8');

      expect(options.googlePlayStore).toBe(false);
    });

    it('should store googlePlayStore when set to true', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8', {
        googlePlayStore: true,
      });

      expect(options.googlePlayStore).toBe(true);
    });

    it('should not include googlePlayStore in capabilities when false', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8', {
        platformName: 'Android',
      });
      const caps = options.getCapabilities();

      expect(caps).not.toHaveProperty('googlePlayStore');
    });

    it('should include googlePlayStore in capabilities when enabled', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8', {
        platformName: 'Android',
        googlePlayStore: true,
      });
      const caps = options.getCapabilities();

      expect(caps).toEqual({
        deviceName: 'Pixel 8',
        platformName: 'Android',
        googlePlayStore: true,
      });
    });
  });

  describe('configFile option', () => {
    it('should have undefined configFile by default', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8');

      expect(options.configFile).toBeUndefined();
    });

    it('should store configFile when provided', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8', {
        configFile: '.maestro/ci-config.yaml',
      });

      expect(options.configFile).toBe('.maestro/ci-config.yaml');
    });

    it('should not include configFile in capabilities', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8', {
        platformName: 'Android',
        configFile: '.maestro/ci-config.yaml',
      });
      const caps = options.getCapabilities();

      expect(caps).toEqual({
        deviceName: 'Pixel 8',
        platformName: 'Android',
      });
      expect(caps).not.toHaveProperty('configFile');
    });

    it('should not include configFile in maestro options', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8', {
        includeTags: ['smoke'],
        configFile: '.maestro/ci-config.yaml',
      });
      const maestroOpts = options.getMaestroOptions();

      expect(maestroOpts).toEqual({
        includeTags: ['smoke'],
      });
      expect(maestroOpts).not.toHaveProperty('configFile');
    });
  });

  describe('metadata option', () => {
    it('should have undefined metadata by default', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8');

      expect(options.metadata).toBeUndefined();
    });

    it('should store metadata when provided', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8', {
        metadata: {
          commitSha: 'abc123def456',
          pullRequestId: '42',
          repoName: 'my-app',
          repoOwner: 'my-org',
        },
      });

      expect(options.metadata).toEqual({
        commitSha: 'abc123def456',
        pullRequestId: '42',
        repoName: 'my-app',
        repoOwner: 'my-org',
      });
    });

    it('should store partial metadata', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8', {
        metadata: {
          commitSha: 'abc123',
        },
      });

      expect(options.metadata).toEqual({
        commitSha: 'abc123',
      });
    });

    it('should not include metadata in capabilities', () => {
      const options = new MaestroOptions('app.apk', './flows', 'Pixel 8', {
        platformName: 'Android',
        metadata: {
          commitSha: 'abc123',
          repoName: 'test-repo',
        },
      });
      const caps = options.getCapabilities();

      expect(caps).toEqual({
        deviceName: 'Pixel 8',
        platformName: 'Android',
      });
      expect(caps).not.toHaveProperty('metadata');
    });
  });

  describe('priority', () => {
    it('accepts high, normal and low in any case', () => {
      expect(
        new MaestroOptions('app.apk', 'flows', 'Pixel 6', { priority: ' LOW ' })
          .priority,
      ).toBe('low');
      expect(new MaestroOptions('app.apk', 'flows', 'Pixel 6').priority).toBe(
        undefined,
      );
    });

    it('rejects anything else', () => {
      expect(
        () =>
          new MaestroOptions('app.apk', 'flows', 'Pixel 6', {
            priority: 'urgent',
          }),
      ).toThrow(
        'Invalid --priority value (urgent). Use one of: high, normal, low.',
      );
    });
  });

  describe('maxFailures', () => {
    it('keeps a whole number from 1 to 1000', () => {
      expect(
        new MaestroOptions('app.apk', 'flows', 'Pixel 6', { maxFailures: 3 })
          .maxFailures,
      ).toBe(3);
      expect(
        new MaestroOptions('app.apk', 'flows', 'Pixel 6').maxFailures,
      ).toBeUndefined();
    });

    it('rejects anything else', () => {
      for (const value of [0, -1, 1.5, 1001, NaN]) {
        expect(
          () =>
            new MaestroOptions('app.apk', 'flows', 'Pixel 6', {
              maxFailures: value,
            }),
        ).toThrow('Invalid --max-failures value');
      }
    });
  });
});
