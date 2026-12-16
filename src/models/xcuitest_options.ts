import { randomUUID } from 'node:crypto';
import TestingBotError from './testingbot_error';
import {
  MAX_RETRY,
  parsePriority,
  validateTimeout,
  type Priority,
  type ArtifactDownloadMode,
  type RunMetadata,
} from './maestro_options';

export type Orientation = 'PORTRAIT' | 'LANDSCAPE';
export type ReportFormat = 'html' | 'junit';
export type ThrottleNetwork = '4G' | '3G' | 'Edge' | 'airplane';

// One metadata shape for every run command (CI fields + --metadata pairs).
export type { RunMetadata };

export interface CustomNetworkProfile {
  uploadSpeed: number; // kbps
  downloadSpeed: number; // kbps
  latency: number; // ms
  loss: number; // percentage
}

export interface XCUITestCapabilities {
  platformName: 'iOS';
  deviceName: string;
  version?: string;
  realDevice?: string;
  tabletOnly?: boolean;
  phoneOnly?: boolean;
  name?: string;
  build?: string;
  'testingbot.geoCountryCode'?: string;
  tunnelIdentifier?: string;
  tunnel?: boolean;
}

export interface XCUITestRunOptions {
  // Screen orientation
  orientation?: Orientation;
  // Localization
  language?: string;
  locale?: string;
  timeZone?: string;
  // Network throttling
  throttle_network?: ThrottleNetwork | CustomNetworkProfile;
  // Test selection: TestClass or TestClass/testMethod
  onlyTesting?: string[];
  skipTesting?: string[];
  // Environment variables / launch arguments for the test runner process
  testEnv?: Record<string, string>;
  testArgs?: string[];
  // Environment variables / launch arguments for the app under test
  appEnv?: Record<string, string>;
  appArgs?: string[];
}

// TestClass, TestClass/testMethod or TestTarget/TestClass/testMethod (the
// xcodebuild -only-testing form; the server drops the target).
const TEST_IDENTIFIER =
  /^[A-Za-z_][A-Za-z0-9_]*(\/[A-Za-z_][A-Za-z0-9_]*){0,2}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

function validateTestIdentifiers(
  list: string[] | undefined,
  flag: string,
): string[] | undefined {
  if (!list) return undefined;
  const cleaned = list.map((t) => t.trim()).filter(Boolean);
  for (const id of cleaned) {
    if (!TEST_IDENTIFIER.test(id)) {
      throw new TestingBotError(
        `Invalid ${flag} entry "${id}": use TestClass or TestClass/testMethod.`,
      );
    }
  }
  return cleaned.length > 0 ? cleaned : undefined;
}

function validateEnvNames(
  env: Record<string, string> | undefined,
  flag: string,
): Record<string, string> | undefined {
  if (!env) return undefined;
  for (const name of Object.keys(env)) {
    if (!ENV_NAME.test(name)) {
      throw new TestingBotError(
        `Invalid ${flag} name "${name}": use letters, digits and underscores, not starting with a digit.`,
      );
    }
  }
  return Object.keys(env).length > 0 ? env : undefined;
}

export default class XCUITestOptions {
  private _app: string;
  private _testApp: string;
  private _device?: string;
  private _version?: string;
  private _realDevice: boolean;
  private _tabletOnly: boolean;
  private _phoneOnly: boolean;
  private _name?: string;
  private _build?: string;
  // Screen orientation
  private _orientation?: Orientation;
  // Localization
  private _language?: string;
  private _locale?: string;
  private _timeZone?: string;
  // Geolocation
  private _geoCountryCode?: string;
  // Network throttling
  private _throttleNetwork?: ThrottleNetwork | CustomNetworkProfile;
  // Test selection and environment
  private _onlyTesting?: string[];
  private _skipTesting?: string[];
  private _testEnv?: Record<string, string>;
  private _testArgs?: string[];
  private _appEnv?: Record<string, string>;
  private _appArgs?: string[];
  // Tunnel
  private _tunnel: boolean;
  private _tunnelIdentifier?: string;
  // --no-tunnel: keep the run off every tunnel, including one already running on the account.
  private _noTunnel: boolean;
  // Execution mode
  private _quiet: boolean;
  private _async: boolean;
  private _dryRun: boolean;
  private _report?: ReportFormat;
  private _reportOutputDir?: string;
  // Debugging
  private _debug: boolean;
  private _retry: number;
  private _timeout: number | undefined;
  private _failFast: boolean;
  private _priority?: Priority;
  private _downloadArtifacts?: ArtifactDownloadMode;
  private _artifactsOutputDir?: string;
  // Metadata
  private _metadata?: RunMetadata;

  public constructor(
    app: string,
    testApp: string,
    device?: string,
    options?: {
      version?: string;
      realDevice?: boolean;
      tabletOnly?: boolean;
      phoneOnly?: boolean;
      name?: string;
      build?: string;
      orientation?: Orientation;
      language?: string;
      locale?: string;
      timeZone?: string;
      geoCountryCode?: string;
      throttleNetwork?: ThrottleNetwork | CustomNetworkProfile;
      onlyTesting?: string[];
      skipTesting?: string[];
      testEnv?: Record<string, string>;
      testArgs?: string[];
      appEnv?: Record<string, string>;
      appArgs?: string[];
      tunnel?: boolean;
      tunnelIdentifier?: string;
      quiet?: boolean;
      async?: boolean;
      dryRun?: boolean;
      report?: ReportFormat;
      reportOutputDir?: string;
      debug?: boolean;
      retry?: number;
      timeout?: number;
      failFast?: boolean;
      priority?: string;
      downloadArtifacts?: ArtifactDownloadMode;
      artifactsOutputDir?: string;
      metadata?: RunMetadata;
    },
  ) {
    this._app = app;
    this._testApp = testApp;
    this._device = device;
    this._version = options?.version;
    this._realDevice = options?.realDevice ?? false;
    this._tabletOnly = options?.tabletOnly ?? false;
    this._phoneOnly = options?.phoneOnly ?? false;

    // Validate contradictory options
    if (this._tabletOnly && this._phoneOnly) {
      throw new TestingBotError(
        'Cannot specify both --phone-only and --tablet-only options',
      );
    }

    this._name = options?.name;
    this._build = options?.build;
    this._orientation = options?.orientation;
    this._language = options?.language;
    this._locale = options?.locale;
    this._timeZone = options?.timeZone;
    this._geoCountryCode = options?.geoCountryCode;
    this._throttleNetwork = options?.throttleNetwork;
    this._onlyTesting = validateTestIdentifiers(
      options?.onlyTesting,
      '--only-testing',
    );
    this._skipTesting = validateTestIdentifiers(
      options?.skipTesting,
      '--skip-testing',
    );
    this._testEnv = validateEnvNames(options?.testEnv, '--test-env');
    this._appEnv = validateEnvNames(options?.appEnv, '--app-env');
    this._testArgs = options?.testArgs?.length ? options.testArgs : undefined;
    this._appArgs = options?.appArgs?.length ? options.appArgs : undefined;
    this._tunnel = options?.tunnel ?? false;
    this._noTunnel = options?.tunnel === false;
    if (this._noTunnel && options?.tunnelIdentifier) {
      throw new Error(
        '--no-tunnel cannot be combined with --tunnel-identifier.',
      );
    }
    this._tunnelIdentifier =
      options?.tunnelIdentifier ??
      (this._tunnel
        ? `xcuitest-testing-${randomUUID().slice(0, 8)}`
        : undefined);
    this._quiet = options?.quiet ?? false;
    this._async = options?.async ?? false;
    this._dryRun = options?.dryRun ?? false;
    this._report = options?.report;
    this._reportOutputDir = options?.reportOutputDir;
    this._debug = options?.debug ?? false;
    this._retry = options?.retry ?? 0;
    if (
      !Number.isInteger(this._retry) ||
      this._retry < 0 ||
      this._retry > MAX_RETRY
    ) {
      throw new TestingBotError(
        `Invalid --retry value (${options?.retry}). It must be an integer between 0 and ${MAX_RETRY}.`,
      );
    }
    this._timeout = options?.timeout;
    validateTimeout(this._timeout);
    this._failFast = options?.failFast ?? false;
    this._priority = parsePriority(options?.priority);
    this._downloadArtifacts = options?.downloadArtifacts;
    this._artifactsOutputDir = options?.artifactsOutputDir;
    this._metadata = options?.metadata;
  }

  public get app(): string {
    return this._app;
  }

  public get testApp(): string {
    return this._testApp;
  }

  public get device(): string | undefined {
    return this._device;
  }

  public get version(): string | undefined {
    return this._version;
  }

  public get realDevice(): boolean {
    return this._realDevice;
  }

  public get tabletOnly(): boolean {
    return this._tabletOnly;
  }

  public get phoneOnly(): boolean {
    return this._phoneOnly;
  }

  public get name(): string | undefined {
    return this._name;
  }

  public get build(): string | undefined {
    return this._build;
  }

  public get orientation(): Orientation | undefined {
    return this._orientation;
  }

  public get language(): string | undefined {
    return this._language;
  }

  public get locale(): string | undefined {
    return this._locale;
  }

  public get timeZone(): string | undefined {
    return this._timeZone;
  }

  public get geoCountryCode(): string | undefined {
    return this._geoCountryCode;
  }

  public get throttleNetwork():
    | ThrottleNetwork
    | CustomNetworkProfile
    | undefined {
    return this._throttleNetwork;
  }

  public get onlyTesting(): string[] | undefined {
    return this._onlyTesting;
  }

  public get skipTesting(): string[] | undefined {
    return this._skipTesting;
  }

  public get testEnv(): Record<string, string> | undefined {
    return this._testEnv;
  }

  public get testArgs(): string[] | undefined {
    return this._testArgs;
  }

  public get appEnv(): Record<string, string> | undefined {
    return this._appEnv;
  }

  public get appArgs(): string[] | undefined {
    return this._appArgs;
  }

  public get tunnel(): boolean {
    return this._tunnel;
  }

  public get tunnelIdentifier(): string | undefined {
    return this._tunnelIdentifier;
  }

  public get noTunnel(): boolean {
    return this._noTunnel;
  }

  public get quiet(): boolean {
    return this._quiet;
  }

  public get async(): boolean {
    return this._async;
  }

  public get dryRun(): boolean {
    return this._dryRun;
  }

  public get report(): ReportFormat | undefined {
    return this._report;
  }

  public get reportOutputDir(): string | undefined {
    return this._reportOutputDir;
  }

  public get debug(): boolean {
    return this._debug;
  }

  public get retry(): number {
    return this._retry;
  }

  public get timeout(): number | undefined {
    return this._timeout;
  }

  public get failFast(): boolean {
    return this._failFast;
  }

  public get priority(): Priority | undefined {
    return this._priority;
  }

  public get downloadArtifacts(): ArtifactDownloadMode | undefined {
    return this._downloadArtifacts;
  }

  public get artifactsOutputDir(): string | undefined {
    return this._artifactsOutputDir;
  }

  public get metadata(): RunMetadata | undefined {
    return this._metadata;
  }

  public getCapabilities(): XCUITestCapabilities {
    const caps: XCUITestCapabilities = {
      platformName: 'iOS',
      deviceName: this._device || '*',
    };

    if (this._version) caps.version = this._version;
    if (this._realDevice) caps.realDevice = 'true';
    if (this._tabletOnly) caps.tabletOnly = true;
    if (this._phoneOnly) caps.phoneOnly = true;
    if (this._name) caps.name = this._name;
    if (this._build) caps.build = this._build;
    if (this._geoCountryCode)
      caps['testingbot.geoCountryCode'] = this._geoCountryCode;
    if (this._tunnelIdentifier) caps.tunnelIdentifier = this._tunnelIdentifier;
    if (this._noTunnel) caps.tunnel = false;

    return caps;
  }

  public getXCUITestOptions(): XCUITestRunOptions | undefined {
    const opts: XCUITestRunOptions = {};

    // Screen orientation
    if (this._orientation) opts.orientation = this._orientation;
    // Localization
    if (this._language) opts.language = this._language;
    if (this._locale) opts.locale = this._locale;
    if (this._timeZone) opts.timeZone = this._timeZone;
    // Network throttling
    if (this._throttleNetwork) opts.throttle_network = this._throttleNetwork;
    // Test selection and environment
    if (this._onlyTesting) opts.onlyTesting = this._onlyTesting;
    if (this._skipTesting) opts.skipTesting = this._skipTesting;
    if (this._testEnv) opts.testEnv = this._testEnv;
    if (this._testArgs) opts.testArgs = this._testArgs;
    if (this._appEnv) opts.appEnv = this._appEnv;
    if (this._appArgs) opts.appArgs = this._appArgs;

    return Object.keys(opts).length > 0 ? opts : undefined;
  }
}
