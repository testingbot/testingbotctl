import { randomUUID } from 'node:crypto';

export interface MaestroConfig {
  flows?: string[];
  includeTags?: string[];
  excludeTags?: string[];
  executionOrder?: 'continue' | 'stop';
  /**
   * Extra files to bundle, as globs relative to the config file, for paths
   * the CLI cannot discover from the flows (e.g. `assertScreenshot` baselines
   * whose path contains a variable).
   */
  includedPaths?: string[];
}

export type Orientation = 'PORTRAIT' | 'LANDSCAPE';
export type ThrottleNetwork = '4G' | '3G' | 'Edge' | 'airplane' | 'disable';
export type ReportFormat = 'html' | 'html-detailed' | 'junit' | 'allure';
export type ArtifactDownloadMode = 'all' | 'failed';

export interface RunMetadata {
  commitSha?: string;
  pullRequestId?: string;
  pullRequestUrl?: string;
  repoName?: string;
  repoOwner?: string;
  /** The repository's web URL on any host; detected from the CI env. */
  repoUrl?: string;
  branch?: string;
  /** Free-form key/value pairs from --metadata, shown on the dashboard. */
  custom?: Record<string, string>;
}

export interface MaestroCapabilities {
  platformName?: 'Android' | 'iOS';
  version?: string;
  deviceName: string;
  name?: string;
  orientation?: Orientation;
  locale?: string;
  timeZone?: string;
  throttle_network?: ThrottleNetwork;
  'testingbot.geoCountryCode'?: string;
  tunnelIdentifier?: string;
  tunnel?: boolean;
  realDevice?: string;
  groups?: string[];
  googlePlayStore?: boolean;
}

export interface MaestroRunOptions {
  includeTags?: string[];
  excludeTags?: string[];
  env?: Record<string, string>;
  /**
   * Like `env`, but the API stores the values encrypted and returns them
   * masked (`options.env[KEY] === '***'`, keys listed in
   * `options.secretEnvKeys`). A key may not appear in both `env` and
   * `secretEnv`.
   */
  secretEnv?: Record<string, string>;
  version?: string;
  /**
   * Turns device animations off (true) or keeps them on (false), overriding
   * `platform.ios/android.disableAnimations` in config.yaml. Left out when
   * neither --disable-animations nor --no-disable-animations is given, so
   * the config file (or the device default) applies.
   */
  disableAnimations?: boolean;
}

/** One device of a --device-matrix run. */
export interface DeviceMatrixCell {
  device: string;
  version?: string;
  realDevice?: boolean;
}

export const MAX_OTHER_APPS = 4;

// Mirror devicecloud.dev: retries are capped at 2 (max 3 total runs per flow).
export const MAX_RETRY = 2;

/**
 * --timeout: minutes to wait for results, counted from when the tests start
 * and shared by every --retry attempt. Without it the CLI waits 60 minutes.
 */
export function validateTimeout(timeout: number | undefined): void {
  if (timeout === undefined) return;
  if (!Number.isInteger(timeout) || timeout < 1) {
    throw new Error(
      `Invalid --timeout value (${timeout}). It must be a whole number of minutes, 1 or more.`,
    );
  }
}

/**
 * --priority: where these runs go in your own queue while they wait for a free
 * parallel slot. high starts before normal, normal before low, then oldest
 * first. It does not take slots from other accounts or raise your limits.
 */
export const PRIORITIES = ['high', 'normal', 'low'] as const;
export type Priority = (typeof PRIORITIES)[number];

export function parsePriority(
  priority: string | undefined,
): Priority | undefined {
  if (priority === undefined) return undefined;
  const level = priority.trim().toLowerCase();
  if (!(PRIORITIES as readonly string[]).includes(level)) {
    throw new Error(
      `Invalid --priority value (${priority}). Use one of: ${PRIORITIES.join(', ')}.`,
    );
  }
  return level as Priority;
}

export default class MaestroOptions {
  private static isIpaFile(app?: string): boolean {
    return app?.toLowerCase().endsWith('.ipa') ?? false;
  }

  /**
   * Options for commands that act on an already-created project (`status`,
   * `artifacts`): no app or flows are uploaded, so only output-related
   * settings apply.
   */
  public static forExistingProject(options: {
    quiet?: boolean;
    report?: ReportFormat;
    reportOutputDir?: string;
    downloadArtifacts?: ArtifactDownloadMode;
    artifactsOutputDir?: string;
    maestroOutput?: boolean;
    debug?: boolean;
    async?: boolean;
  }): MaestroOptions {
    return new MaestroOptions('', [], undefined, options);
  }

  private _app: string;
  private _appBinaryId?: number;
  private _appUrl?: string;
  private _flows: string[];
  private _otherApps: string[];
  private _device?: string;
  private _deviceMatrix?: DeviceMatrixCell[];
  private _includeTags?: string[];
  private _excludeTags?: string[];
  private _excludeFlows?: string[];
  private _platformName?: 'Android' | 'iOS';
  private _version?: string;
  private _name?: string;
  private _orientation?: Orientation;
  private _locale?: string;
  private _timeZone?: string;
  private _throttleNetwork?: ThrottleNetwork;
  private _geoCountryCode?: string;
  private _env?: Record<string, string>;
  private _secretEnv?: Record<string, string>;
  private _maestroVersion?: string;
  // Tunnel
  private _tunnel: boolean;
  private _tunnelIdentifier?: string;
  // --no-tunnel: keep the run off every tunnel, including one already running on the account.
  private _noTunnel: boolean;
  private _quiet: boolean;
  private _async: boolean;
  private _dryRun: boolean;
  private _report?: ReportFormat;
  private _reportOutputDir?: string;
  private _realDevice: boolean;
  private _downloadArtifacts?: ArtifactDownloadMode;
  private _maestroOutput: boolean;
  private _artifactsOutputDir?: string;
  private _ignoreChecksumCheck: boolean;
  private _shardSplit?: number;
  private _maxFailures?: number;
  private _retry: number;
  private _timeout: number | undefined;
  private _failFast: boolean;
  private _priority?: Priority;
  private _cancelPrevious: boolean;
  private _debug: boolean;
  private _configFile?: string;
  private _groups?: string[];
  private _googlePlayStore: boolean;
  private _disableAnimations?: boolean;
  // Metadata
  private _metadata?: RunMetadata;

  public constructor(
    app: string,
    flows: string | string[],
    device?: string,
    options?: {
      includeTags?: string[];
      excludeTags?: string[];
      excludeFlows?: string[];
      platformName?: 'Android' | 'iOS';
      version?: string;
      deviceMatrix?: DeviceMatrixCell[];
      name?: string;
      orientation?: Orientation;
      locale?: string;
      timeZone?: string;
      throttleNetwork?: ThrottleNetwork;
      geoCountryCode?: string;
      env?: Record<string, string>;
      secretEnv?: Record<string, string>;
      maestroVersion?: string;
      tunnel?: boolean;
      tunnelIdentifier?: string;
      quiet?: boolean;
      async?: boolean;
      dryRun?: boolean;
      report?: ReportFormat;
      reportOutputDir?: string;
      realDevice?: boolean;
      downloadArtifacts?: ArtifactDownloadMode;
      artifactsOutputDir?: string;
      maestroOutput?: boolean;
      ignoreChecksumCheck?: boolean;
      shardSplit?: number;
      maxFailures?: number;
      retry?: number;
      timeout?: number;
      failFast?: boolean;
      priority?: string;
      cancelPrevious?: boolean;
      debug?: boolean;
      configFile?: string;
      groups?: string[];
      googlePlayStore?: boolean;
      disableAnimations?: boolean;
      metadata?: RunMetadata;
      otherApps?: string[];
      appBinaryId?: number;
      appUrl?: string;
    },
  ) {
    this._app = app;
    this._appBinaryId = options?.appBinaryId;
    this._appUrl = options?.appUrl;
    this._flows = flows ? (Array.isArray(flows) ? flows : [flows]) : [];
    this._otherApps = options?.otherApps ?? [];
    if (this._otherApps.length > MAX_OTHER_APPS) {
      throw new Error(
        `Too many other apps (${this._otherApps.length}). Maximum is ${MAX_OTHER_APPS}.`,
      );
    }
    this._device = device;
    this._deviceMatrix = options?.deviceMatrix;
    this._includeTags = options?.includeTags;
    this._excludeTags = options?.excludeTags;
    this._excludeFlows = options?.excludeFlows;
    this._platformName = options?.platformName;
    this._version = options?.version;
    this._name = options?.name;
    this._orientation = options?.orientation;
    this._locale = options?.locale;
    this._timeZone = options?.timeZone;
    this._throttleNetwork = options?.throttleNetwork;
    this._geoCountryCode = options?.geoCountryCode;
    this._env = options?.env;
    this._secretEnv = options?.secretEnv;
    const duplicateKeys = Object.keys(this._secretEnv ?? {}).filter((key) =>
      Object.prototype.hasOwnProperty.call(this._env ?? {}, key),
    );
    if (duplicateKeys.length > 0) {
      throw new Error(
        `Environment variable ${duplicateKeys
          .map((key) => `"${key}"`)
          .join(
            ', ',
          )} was given to both --env and --secret-env. Pass it with one flag only, counting --env-file and --secret-env-file.`,
      );
    }
    this._maestroVersion = options?.maestroVersion;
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
        ? `maestro-testing-${randomUUID().slice(0, 8)}`
        : undefined);
    this._quiet = options?.quiet ?? false;
    this._async = options?.async ?? false;
    this._dryRun = options?.dryRun ?? false;
    this._report = options?.report;
    this._reportOutputDir = options?.reportOutputDir;
    // IPA files can only be tested on real iOS devices, so automatically enable realDevice
    this._realDevice =
      MaestroOptions.isIpaFile(app) || (options?.realDevice ?? false);
    this._downloadArtifacts = options?.downloadArtifacts;
    this._maestroOutput = options?.maestroOutput ?? false;
    this._artifactsOutputDir = options?.artifactsOutputDir;
    this._ignoreChecksumCheck = options?.ignoreChecksumCheck ?? false;
    this._shardSplit = options?.shardSplit;
    if (
      options?.maxFailures !== undefined &&
      (!Number.isInteger(options.maxFailures) ||
        options.maxFailures < 1 ||
        options.maxFailures > 1000)
    ) {
      throw new Error(
        `Invalid --max-failures value (${options.maxFailures}). Use a whole number from 1 to 1000.`,
      );
    }
    this._maxFailures = options?.maxFailures;
    this._cancelPrevious = options?.cancelPrevious ?? false;
    this._retry = options?.retry ?? 0;
    if (
      !Number.isInteger(this._retry) ||
      this._retry < 0 ||
      this._retry > MAX_RETRY
    ) {
      throw new Error(
        `Invalid --retry value (${options?.retry}). It must be an integer between 0 and ${MAX_RETRY}.`,
      );
    }
    this._timeout = options?.timeout;
    validateTimeout(this._timeout);
    this._failFast = options?.failFast ?? false;
    this._priority = parsePriority(options?.priority);
    this._debug = options?.debug ?? false;
    this._configFile = options?.configFile;
    this._groups = options?.groups;
    this._googlePlayStore = options?.googlePlayStore ?? false;
    this._disableAnimations = options?.disableAnimations;
    this._metadata = options?.metadata;
  }

  public get app(): string {
    return this._app;
  }

  /**
   * ID of an existing project whose uploaded app should be reused instead of
   * uploading `app`. Set by --app-binary-id.
   */
  public get appBinaryId(): number | undefined {
    return this._appBinaryId;
  }

  /** Download URL for the app under test (--app-url), used instead of `app`. */
  public get appUrl(): string | undefined {
    return this._appUrl;
  }

  public get flows(): string[] {
    return this._flows;
  }

  public get otherApps(): string[] {
    return this._otherApps;
  }

  public get device(): string | undefined {
    return this._device;
  }

  /** Devices of a --device-matrix run; undefined for a single-device run. */
  public get deviceMatrix(): DeviceMatrixCell[] | undefined {
    return this._deviceMatrix;
  }

  public get includeTags(): string[] | undefined {
    return this._includeTags;
  }

  /** Flow files, directories or globs to leave out of the bundle (--exclude-flows). */
  public get excludeFlows(): string[] | undefined {
    return this._excludeFlows;
  }

  public get excludeTags(): string[] | undefined {
    return this._excludeTags;
  }

  public get platformName(): 'Android' | 'iOS' | undefined {
    return this._platformName;
  }

  public get version(): string | undefined {
    return this._version;
  }

  public get name(): string | undefined {
    return this._name;
  }

  public get orientation(): Orientation | undefined {
    return this._orientation;
  }

  public get locale(): string | undefined {
    return this._locale;
  }

  public get timeZone(): string | undefined {
    return this._timeZone;
  }

  public get throttleNetwork(): ThrottleNetwork | undefined {
    return this._throttleNetwork;
  }

  public get geoCountryCode(): string | undefined {
    return this._geoCountryCode;
  }

  public get env(): Record<string, string> | undefined {
    return this._env;
  }

  public get secretEnv(): Record<string, string> | undefined {
    return this._secretEnv;
  }

  /** Names of the `--secret-env` variables; safe to log. */
  public get secretEnvKeys(): string[] {
    return Object.keys(this._secretEnv ?? {});
  }

  public get maestroVersion(): string | undefined {
    return this._maestroVersion;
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

  public get realDevice(): boolean {
    return this._realDevice;
  }

  public get downloadArtifacts(): ArtifactDownloadMode | undefined {
    return this._downloadArtifacts;
  }

  /** --maestro-output: also fetch each flow's raw Maestro output bundle. */
  public get maestroOutput(): boolean {
    return this._maestroOutput;
  }

  public get artifactsOutputDir(): string | undefined {
    return this._artifactsOutputDir;
  }

  public get ignoreChecksumCheck(): boolean {
    return this._ignoreChecksumCheck;
  }

  public get shardSplit(): number | undefined {
    return this._shardSplit;
  }

  /**
   * --max-failures: sent as the run's `failFast`, so TestingBot itself stops
   * each run once this many flows (shards, when sharded) have failed. Unlike
   * --fail-fast it needs no running CLI, so it works with --async too.
   */
  public get maxFailures(): number | undefined {
    return this._maxFailures;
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

  public get cancelPrevious(): boolean {
    return this._cancelPrevious;
  }

  public get debug(): boolean {
    return this._debug;
  }

  public get configFile(): string | undefined {
    return this._configFile;
  }

  public get metadata(): RunMetadata | undefined {
    return this._metadata;
  }

  public get groups(): string[] | undefined {
    return this._groups;
  }

  public get googlePlayStore(): boolean {
    return this._googlePlayStore;
  }

  public get disableAnimations(): boolean | undefined {
    return this._disableAnimations;
  }

  public getMaestroOptions(): MaestroRunOptions | undefined {
    const opts: MaestroRunOptions = {};

    if (this._includeTags && this._includeTags.length > 0) {
      opts.includeTags = this._includeTags;
    }
    if (this._excludeTags && this._excludeTags.length > 0) {
      opts.excludeTags = this._excludeTags;
    }
    if (this._env && Object.keys(this._env).length > 0) {
      opts.env = this._env;
    }
    if (this._secretEnv && Object.keys(this._secretEnv).length > 0) {
      opts.secretEnv = this._secretEnv;
    }
    if (this._maestroVersion) {
      opts.version = this._maestroVersion;
    }
    if (this._disableAnimations !== undefined) {
      opts.disableAnimations = this._disableAnimations;
    }

    return Object.keys(opts).length > 0 ? opts : undefined;
  }

  /**
   * One capability set per device: the matrix cells when --device-matrix was
   * given, otherwise the single device from --device/--deviceVersion.
   */
  public getCapabilitiesList(
    detectedPlatform?: 'Android' | 'iOS',
  ): MaestroCapabilities[] {
    if (this._deviceMatrix && this._deviceMatrix.length > 0) {
      return this._deviceMatrix.map((cell) =>
        this.getCapabilities(detectedPlatform, cell),
      );
    }
    return [this.getCapabilities(detectedPlatform)];
  }

  public getCapabilities(
    detectedPlatform?: 'Android' | 'iOS',
    cell?: DeviceMatrixCell,
  ): MaestroCapabilities {
    // Use provided platform, or detected platform, or default based on extension
    let platformName = this._platformName ?? detectedPlatform;
    let deviceName = cell?.device ?? this._device;
    const version = cell ? cell.version : this._version;
    // A cell's :real suffix adds to --real-device (or an .ipa app), which
    // applies to the whole matrix.
    const realDevice = this._realDevice || Boolean(cell?.realDevice);

    // Fallback to extension-based detection if no platform determined
    if (!platformName) {
      const ext = this._app?.toLowerCase().split('.').pop();
      const isAndroid = ext === 'apk' || ext === 'apks';
      platformName = isAndroid ? 'Android' : 'iOS';
    }

    // Default device to wildcard if not specified
    if (!deviceName) {
      deviceName = '*';
    }

    const caps: MaestroCapabilities = {
      deviceName,
      platformName,
    };

    if (version) caps.version = version;
    if (this._name) caps.name = this._name;
    if (this._orientation) caps.orientation = this._orientation;
    if (this._locale) caps.locale = this._locale;
    if (this._timeZone) caps.timeZone = this._timeZone;
    if (this._throttleNetwork) caps.throttle_network = this._throttleNetwork;
    if (this._geoCountryCode)
      caps['testingbot.geoCountryCode'] = this._geoCountryCode;
    if (this._tunnelIdentifier) caps.tunnelIdentifier = this._tunnelIdentifier;
    if (this._noTunnel) caps.tunnel = false;
    if (realDevice) caps.realDevice = 'true';
    if (this._groups && this._groups.length > 0) caps.groups = this._groups;
    if (this._googlePlayStore) caps.googlePlayStore = true;

    return caps;
  }
}
