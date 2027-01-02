import MaestroOptions, { MaestroConfig } from '../models/maestro_options';
import logger from '../logger';
import Credentials from '../models/credentials';
import axios from 'axios';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { glob } from 'glob';
import * as yaml from 'js-yaml';
import archiver from 'archiver';
import { io, Socket } from 'socket.io-client';
import { proxyAgent } from '../utils/proxy';
import TestingBotError from '../models/testingbot_error';
import { checkFlow } from '../utils/flow_check';
import utils from '../utils';
import { detectPlatformFromFile } from '../utils/file-type-detector';
import pc from 'picocolors';
import BaseProvider, { ProviderResult } from './base_provider';
import type { JsonFlowResult, JsonRunResult } from '../utils/json_output';
import { junitToAllureResults, writeAllureResults } from '../utils/allure';
import {
  APP_EXTENSIONS,
  appExtension,
  downloadApp,
  extractAppBundle,
  isAppUrl,
  isSupportedAppExtension,
} from '../utils/app_source';
import { setTitle } from '../ui/terminal-title';
import { linkUrl } from '../ui/terminal';
import { HTTP, SOCKET } from '../config/constants';
import { downloadToFile } from '../utils/download';
import { maskEnv } from '../utils/secret_env';

const execFileAsync = promisify(execFile);

const FLOW_SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
const FLOW_ANIMATION_MS = 120;
// Single-column glyph so it does not disturb the row-width math used by the
// in-place table redraw; marks flow rows that are retry attempts.
const RETRY_ICON = '↻';
const TERMINAL_RUN_STATUSES: ReadonlySet<MaestroRunInfo['status']> = new Set([
  'DONE',
  'FAILED',
  'CANCELLED',
]);

export interface MaestroRunAssets {
  logs?: Record<string, string>;
  video?: string | false;
  screenshots?: string[];
  /**
   * Maestro's own output for the session as a tar: per flow commands.json,
   * manifest.json, screen-hierarchy/*.json and step screenshots, with the
   * relative paths commands.json references. Absent on older sessions.
   */
  maestro_output?: string;
}

export type MaestroFlowStatus =
  | 'WAITING'
  | 'READY'
  | 'DONE'
  | 'FAILED'
  | 'CANCELLED';

export interface MaestroFlowInfo {
  id: number;
  name: string;
  report?: string;
  requested_at?: string;
  completed_at?: string;
  status: MaestroFlowStatus;
  success?: number;
  test_case_id?: number;
  shard_index?: number;
  /** The flow files a sharded attempt runs (relative paths), in order. */
  flows?: string[];
  error_messages?: string[];
  assets?: MaestroRunAssets;
}

export interface MaestroRunEnvironment {
  device?: string;
  name?: string;
  version?: string;
}

export interface MaestroRunInfo {
  id: number;
  status: 'WAITING' | 'READY' | 'DONE' | 'FAILED' | 'CANCELLED';
  capabilities: {
    deviceName: string;
    platformName: string;
    version?: string;
  };
  environment?: MaestroRunEnvironment;
  success: number;
  report?: string;
  options?: Record<string, unknown>;
  assets?: MaestroRunAssets;
  flows?: MaestroFlowInfo[];
  error_messages?: string[];
}

export interface MaestroRunDetails extends MaestroRunInfo {
  completed: boolean;
  assets_synced: boolean;
}

export interface MaestroStatusResponse {
  runs: MaestroRunInfo[];
  success: boolean;
  completed: boolean;
}

export type MaestroResult = ProviderResult<MaestroRunInfo>;

/** One entry of GET /app-automate/maestro (project list). */
export interface MaestroProjectSummary {
  id: number;
  name: string;
  created_at: string;
  updated_at: string;
  completed: boolean;
  app?: {
    app_url?: string;
    icon_url?: string | null;
    app_version?: string | null;
    bundle_id?: string | null;
  };
  flows?: { id: number; name: string }[];
  runs: number[];
}

export interface MaestroProjectListResponse {
  data: MaestroProjectSummary[];
  meta: { offset: number; count: number; total: number };
}

export interface ListProjectsParams {
  count?: number;
  offset?: number;
}

export interface MaestroSocketMessage {
  id: number;
  payload: string;
}

export interface MissingFileReference {
  flowFile: string;
  referencedFile: string;
  resolvedPath: string;
  /** Extra advice printed after the reference, e.g. for variable paths. */
  hint?: string;
}

export interface DuplicateFlowReference {
  // A top-level flow (resolved path) that is also invoked via runFlow by
  // another top-level flow, so it executes both standalone and as a subflow.
  referencedFlow: string;
  // Resolved paths of the top-level flow(s) that invoke it via runFlow.
  referencedBy: string[];
}

type CollectedFlows = NonNullable<Awaited<ReturnType<Maestro['collectFlows']>>>;

export default class Maestro extends BaseProvider<MaestroOptions> {
  protected readonly URL = 'https://api.testingbot.com/v1/app-automate/maestro';
  protected readonly jsonProvider = 'maestro' as const;

  private detectedPlatform: 'Android' | 'iOS' | undefined = undefined;
  private socket: Socket | null = null;
  private updateServer: string | null = null;
  private updateKey: string | null = null;
  private socketFallbackWarned = false;
  private otherAppUrls: string[] = [];
  // Top-level flows in the uploaded bundle, for the device-matrix summary.
  private uploadedFlowCount: number | undefined = undefined;

  private flowAnimationFrame = 0;
  private flowAnimationTimer: NodeJS.Timeout | null = null;
  /** Set when --timeout stopped the runs; the result then fails with it. */
  private timeoutError: string | undefined;
  /** `status --wait`: watching a project this command did not start. */
  private watchOnly = false;
  /** `rerun`: the runs being re-run; status polls are narrowed to these. */
  private runScope: Set<number> | undefined;
  // `testingbot maestro artifacts --flow`: the flow attempts whose assets to
  // download. Undefined downloads every flow of the runs being downloaded.
  private artifactFlowIds: Set<number> | undefined;
  private latestFlows: MaestroFlowInfo[] = [];
  private latestDisplayedLineCount = 0;
  private flowsTableDisplayed = false;
  // Tracks whether the currently-drawn table header includes the "Fail reason"
  // column. When failures appear after the header was first drawn (e.g. a flow
  // fails while others still run, or during a retry), the header is redrawn so
  // the live in-place rows can show fail reasons instead of waiting for the
  // final summary.
  private flowTableHasFailuresColumn = false;
  // Maps a flow's MaestroRunTest id to its 1-based attempt number within its
  // logical group. Attempt > 1 means the row is a retry. Recomputed on render.
  private flowAttempts: Map<number, number> = new Map();
  // Run each flow row belongs to. With a device matrix the same flow name
  // appears once per run: attempts are counted per run (otherwise the second
  // device's rows read as retries) and each row names its device.
  private flowRuns: Map<number, MaestroRunInfo> = new Map();
  private flowTableHasSeveralRuns = false;

  public constructor(credentials: Credentials, options: MaestroOptions) {
    super(credentials, options);
  }

  private static readonly SUPPORTED_APP_EXTENSIONS = APP_EXTENSIONS;

  // Local path of the app once a URL was downloaded or a .tar.gz extracted;
  // the upload pipeline reads this instead of options.app.
  private resolvedAppPath: string | undefined = undefined;
  private appTempDirs: string[] = [];

  /** The app path to upload: the materialized download/extraction, else the option. */
  private get appPath(): string {
    return this.resolvedAppPath ?? this.options.app;
  }

  /**
   * Rejects an app path that is missing, has an unsupported extension, or is
   * unreadable. With --app-url only the URL syntax is checked here; the file
   * is validated after download.
   */
  private async validateAppFile(): Promise<void> {
    if (this.options.appUrl) {
      if (!isAppUrl(this.options.appUrl)) {
        throw new TestingBotError(
          `Invalid --app-url: "${this.options.appUrl}" is not an http(s) URL.`,
        );
      }
      return;
    }

    if (!this.options.app) {
      throw new TestingBotError(`app option is required`);
    }

    if (!isSupportedAppExtension(this.options.app)) {
      const appExt = appExtension(this.options.app);
      throw new TestingBotError(
        `Unsupported app file format: ${appExt || '(no extension)'}. ` +
          `Supported formats: ${Maestro.SUPPORTED_APP_EXTENSIONS.join(', ')}`,
      );
    }

    await fs.promises.access(this.options.app, fs.constants.R_OK).catch(() => {
      throw new TestingBotError(
        `Provided app path does not exist ${this.options.app}`,
      );
    });
  }

  /**
   * Turns --app-url and .tar.gz inputs into a local app the upload pipeline
   * understands: downloads the URL, then extracts a .tar.gz to its .app
   * bundle. No-op for plain local files. Temp directories are removed by
   * cleanupAppTemp() once the upload is done.
   */
  private async materializeApp(): Promise<void> {
    if (this.options.appBinaryId != null) return;

    let current = this.options.app;
    if (this.options.appUrl) {
      const downloaded = await downloadApp(this.options.appUrl, {
        quiet: this.options.quiet,
        log: (message) => logger.info(message),
      });
      this.appTempDirs.push(downloaded.tmpDir);
      current = downloaded.filePath;
      if (!isSupportedAppExtension(current)) {
        throw new TestingBotError(
          `Downloaded file ${path.basename(current)} is not a supported app format (${APP_EXTENSIONS.join(', ')}).`,
        );
      }
    }

    if (appExtension(current) === '.tar.gz') {
      if (!this.options.quiet) {
        logger.info(`Extracting ${path.basename(current)}`);
      }
      const extracted = await extractAppBundle(current);
      this.appTempDirs.push(extracted.tmpDir);
      current = extracted.appPath;
      if (!this.options.quiet) {
        logger.info(`Found app bundle ${path.basename(current)}`);
      }
    }

    this.resolvedAppPath = current === this.options.app ? undefined : current;
  }

  private async cleanupAppTemp(): Promise<void> {
    const dirs = this.appTempDirs.splice(0);
    await Promise.all(
      dirs.map((dir) =>
        fs.promises.rm(dir, { recursive: true, force: true }).catch((err) => {
          logger.warn(
            `Failed to clean up temporary app dir ${dir}: ${err instanceof Error ? err.message : err}`,
          );
        }),
      ),
    );
  }

  private async validate(): Promise<boolean> {
    const reusingApp = this.options.appBinaryId != null;
    const sources = [
      this.options.app ? 'an app file' : null,
      this.options.appUrl ? '--app-url' : null,
      reusingApp ? '--app-binary-id' : null,
    ].filter(Boolean);
    if (sources.length > 1) {
      throw new TestingBotError(
        `Pass only one app source, not ${sources.join(' and ')}.`,
      );
    }
    if (!reusingApp) {
      await this.validateAppFile();
    }

    if (this.options.flows === undefined || this.options.flows.length === 0) {
      throw new TestingBotError(`flows option is required`);
    }

    const matrix = this.options.deviceMatrix;
    if (matrix && matrix.length > 0) {
      // --real-device is allowed: it (or an .ipa app, which implies it)
      // applies to every cell. Device and version must live in the cells.
      if (this.options.device || this.options.version) {
        throw new TestingBotError(
          '--device-matrix cannot be combined with --device or --deviceVersion: list every device as a matrix cell instead.',
        );
      }
      const seen = new Set<string>();
      for (const cell of matrix) {
        const key = `${cell.device}|${cell.version ?? ''}|${cell.realDevice ? 'real' : ''}`;
        if (seen.has(key)) {
          throw new TestingBotError(
            `--device-matrix lists "${cell.device}${cell.version ? `:${cell.version}` : ''}" more than once.`,
          );
        }
        seen.add(key);
      }
    }

    if (this.options.report && !this.options.reportOutputDir) {
      throw new TestingBotError(
        `--report-output-dir is required when --report is specified`,
      );
    }

    // Validate other-apps count and extensions
    const otherApps = this.options.otherApps;
    if (otherApps.length > 4) {
      throw new TestingBotError(
        `Too many other apps (${otherApps.length}). Maximum is 4.`,
      );
    }
    for (const otherAppEntry of otherApps) {
      if (Maestro.isOtherAppUrl(otherAppEntry)) {
        continue;
      }
      const otherExt = path.extname(otherAppEntry).toLowerCase();
      if (!Maestro.SUPPORTED_APP_EXTENSIONS.includes(otherExt)) {
        throw new TestingBotError(
          `Unsupported other-app file format: ${otherExt || '(no extension)'} for ${otherAppEntry}. ` +
            `Supported formats: ${Maestro.SUPPORTED_APP_EXTENSIONS.join(', ')}, or a tb:// / http(s):// URL`,
        );
      }
    }

    // Build list of all file checks to run in parallel
    const fileChecks: Promise<void>[] = [];

    for (const otherAppEntry of otherApps) {
      if (Maestro.isOtherAppUrl(otherAppEntry)) {
        continue;
      }
      fileChecks.push(
        fs.promises.access(otherAppEntry, fs.constants.R_OK).catch(() => {
          throw new TestingBotError(
            `Provided other-app path does not exist ${otherAppEntry}`,
          );
        }),
      );
    }

    if (this.options.configFile) {
      fileChecks.push(
        fs.promises
          .access(this.options.configFile, fs.constants.R_OK)
          .catch(() => {
            throw new TestingBotError(
              `Specified config file does not exist: ${this.options.configFile}`,
            );
          }),
      );
    }

    // Check if all flows paths exist (can be files, directories or glob patterns)
    for (const flowsPath of this.options.flows) {
      const isGlobPattern =
        flowsPath.includes('*') ||
        flowsPath.includes('?') ||
        flowsPath.includes('{');

      if (!isGlobPattern) {
        fileChecks.push(
          fs.promises.access(flowsPath, fs.constants.R_OK).catch(() => {
            throw new TestingBotError(`flows path does not exist ${flowsPath}`);
          }),
        );
      }
    }

    if (this.options.reportOutputDir) {
      fileChecks.push(this.ensureOutputDirectory(this.options.reportOutputDir));
    }

    if (this.options.downloadArtifacts && this.options.artifactsOutputDir) {
      fileChecks.push(
        this.ensureOutputDirectory(this.options.artifactsOutputDir),
      );
    }

    await Promise.all(fileChecks);

    return true;
  }

  /**
   * Detect platform from app file content using magic bytes
   */
  private async detectPlatform(): Promise<'Android' | 'iOS' | undefined> {
    const appPath = this.appPath;
    if (!appPath) return undefined;

    return detectPlatformFromFile(appPath);
  }

  public async run(): Promise<MaestroResult> {
    if (!(await this.validate())) {
      return {
        success: false,
        outcome: 'error',
        error: 'Validation failed',
        runs: [],
      };
    }

    if (this.options.dryRun) {
      // Detect platform for dry-run output (no network call needed)
      if (!this.options.platformName) {
        this.detectedPlatform = await this.detectPlatform();
      }

      const capabilities = this.options.getCapabilitiesList(
        this.detectedPlatform,
      );
      this.checkAppsFor(
        [this.appPath, ...this.options.otherApps],
        capabilities,
      );
      const maestroOptions = this.options.getMaestroOptions();
      const metadata = this.options.metadata;

      // Process flows to show actual zip structure
      const flowResult = await this.collectFlows();
      await this.checkFlowSyntax(flowResult);

      const otherApps = this.options.otherApps;
      const otherAppPaths = otherApps.filter((v) => !Maestro.isOtherAppUrl(v));
      let uploadCounter = 0;
      const previewOtherAppUrls = otherApps.map((entry) =>
        Maestro.isOtherAppUrl(entry)
          ? entry
          : `<tb://appkey-other-app-${++uploadCounter}>`,
      );

      this.printDryRunSummary({
        provider: 'Maestro',
        apiUrl: this.URL,
        uploads: [
          this.options.appBinaryId != null
            ? {
                label: 'App',
                filePath: `(reuse app of project ${this.options.appBinaryId})`,
                endpoint: `${this.URL}/app/${this.options.appBinaryId}/reuse`,
              }
            : {
                label: 'App',
                filePath: this.options.appUrl
                  ? `${this.options.appUrl} (downloaded at run time)`
                  : this.options.app,
                endpoint: `${this.URL}/app`,
              },
          ...otherAppPaths.map((p, i) => ({
            label: `Other App ${i + 1}`,
            filePath: p,
            endpoint: `${this.URL}/other-apps`,
          })),
          {
            label: 'Flows',
            filePath: this.options.flows.join(', '),
            endpoint: `${this.URL}/<appId>/tests`,
          },
        ],
        runPayload: {
          capabilities,
          // Never print environment values, not even in a dry run.
          ...(maestroOptions && {
            maestroOptions: maskEnv(maestroOptions),
          }),
          ...(this.options.shardSplit && {
            shardSplit: this.options.shardSplit,
          }),
          ...(this.options.maxFailures && {
            failFast: this.options.maxFailures,
          }),
          ...(metadata && { metadata }),
          ...(this.options.priority && { priority: this.options.priority }),
          ...(this.options.cancelPrevious && { cancelPrevious: true }),
          ...(otherApps.length > 0 && {
            otherApps: previewOtherAppUrls,
          }),
        },
      });

      // Show zip structure details
      if (flowResult) {
        const { allFlowFiles, topLevelFlowFiles, baseDir } = flowResult;
        const effectiveBase = this.zipBaseDirectory(allFlowFiles, baseDir);
        const topLevelSet = new Set(
          topLevelFlowFiles.map((f) => path.resolve(f)),
        );
        logger.info(
          'Zip structure (files as they will appear in the archive):',
        );
        for (const file of allFlowFiles) {
          const resolved = path.resolve(file);
          const archiveName = this.archiveNameFor(resolved, effectiveBase);
          const ext = path.extname(archiveName).toLowerCase();
          const isFlowYaml =
            (ext === '.yaml' || ext === '.yml') &&
            !this.isConfigFile(archiveName);
          let tag = '';
          if (isFlowYaml) {
            tag = topLevelSet.has(resolved)
              ? '  (runs standalone)'
              : '  (subflow — runFlow only)';
          }
          logger.info(`  ${archiveName}${tag}`);
        }
        logger.info(`  Base directory: ${path.resolve(effectiveBase)}`);
      } else {
        logger.info('Flows: single .zip file (uploaded as-is)');
      }

      return { success: true, outcome: 'dry-run', runs: [] };
    }

    try {
      setTitle('maestro');
      // Quick connectivity check before starting uploads
      await this.ensureConnectivity();

      // Before the app, so a typo in a flow doesn't cost an app upload.
      const flows = await this.collectFlows();
      await this.checkFlowSyntax(flows);

      // Download --app-url / extract .tar.gz so detection and upload see a
      // plain local app.
      setTitle('maestro · preparing app');
      await this.materializeApp();

      // Detect platform from file content if not explicitly provided
      if (!this.options.platformName) {
        this.detectedPlatform = await this.detectPlatform();
      }

      setTitle('maestro · uploading app');
      try {
        this.checkAppsFor(
          [this.appPath, ...this.options.otherApps],
          this.options.getCapabilitiesList(this.detectedPlatform),
        );
        await this.uploadApp();
      } finally {
        await this.cleanupAppTemp();
      }
      if (!this.options.quiet) {
        logger.info(
          `App ready. Project ID: ${this.appId} (reuse this app later with --app-binary-id ${this.appId})`,
        );
      }

      if (this.options.otherApps.length > 0) {
        setTitle('maestro · uploading other apps');
        await this.uploadOtherApps();
      }

      if (!this.options.quiet) {
        logger.info('Uploading Maestro Flows');
      }
      setTitle('maestro · uploading flows');
      await this.uploadFlows(flows);

      if (this.options.tunnel && this.options.async) {
        throw new TestingBotError(
          'Cannot use --tunnel with --async mode. The tunnel would close when the CLI exits. Use a standalone tunnel instead.',
        );
      }

      if (this.options.failFast && this.options.async) {
        throw new TestingBotError(
          'Cannot use --fail-fast with --async mode. Stopping on a failure requires waiting for results.',
        );
      }

      if (this.options.timeout && this.options.async) {
        throw new TestingBotError(
          'Cannot use --timeout with --async mode. The CLI does not wait for results in async mode.',
        );
      }

      if (this.options.retry > 0 && this.options.async) {
        throw new TestingBotError(
          'Cannot use --retry with --async mode. Retrying failed flows requires waiting for results.',
        );
      }

      await this.startTunnel();

      if (!this.options.quiet) {
        logger.info('Running Maestro Tests');
      }
      setTitle('maestro · queued');
      await this.runTests();

      if (this.options.async) {
        if (!this.options.quiet) {
          logger.info(`Tests started in async mode. Project ID: ${this.appId}`);
          logger.info(
            `View realtime results: ${linkUrl(this.dashboardUrl() as string)}`,
          );
        }
        return { success: true, outcome: 'started', runs: [] };
      }

      this.setupSignalHandlers();

      // Connect to real-time update server (unless --quiet is specified)
      // this.connectToUpdateServer();

      if (!this.options.quiet) {
        logger.info('Waiting for test results...');
      }
      const result = await this.waitForCompletion();

      // Clean up
      this.disconnectFromUpdateServer();
      this.removeSignalHandlers();
      await this.stopTunnel();

      return result;
    } catch (error) {
      // Clean up on error
      this.spinner.stop();
      this.stopFlowAnimation();
      this.disconnectFromUpdateServer();
      this.removeSignalHandlers();
      await this.stopTunnel();
      await this.cleanupAppTemp();
      setTitle('maestro · ✘ error');

      logger.error(error instanceof Error ? error.message : error);
      // Display the cause if available
      if (error instanceof Error && error.cause) {
        const causeMessage = this.extractErrorMessage(error.cause);
        if (causeMessage) {
          logger.error(`  Reason: ${causeMessage}`);
        }
      }
      return {
        success: false,
        outcome: 'error',
        error: error instanceof Error ? error.message : String(error),
        runs: [],
      };
    }
  }

  /**
   * `testingbot upload`: uploads (or dedupes) the app and returns the project
   * id that can be passed to `--app-binary-id`. No flows, no run.
   */
  public async uploadOnly(): Promise<
    { success: true; appId: number } | { success: false; error: string }
  > {
    try {
      await this.validateAppFile();
      await this.ensureConnectivity();
      await this.materializeApp();
      await this.uploadApp();
      if (this.appId == null) {
        throw new TestingBotError('Upload did not return a project id');
      }
      return { success: true, appId: this.appId };
    } catch (error) {
      this.spinner.stop();
      const result = this.errorResult(error);
      return { success: false, error: result.error ?? 'Upload failed' };
    } finally {
      await this.cleanupAppTemp();
    }
  }

  /**
   * Creates a fresh project that shares the stored app of `sourceId`
   * (--app-binary-id). The server reports the app's platform, which replaces
   * file-based detection when --platform was not given.
   */
  private async reuseApp(sourceId: number): Promise<void> {
    if (!this.options.quiet) {
      logger.info(`Reusing app of project ${sourceId}`);
    }
    const data = await this.withRetry(
      `Reusing app of project ${sourceId}`,
      async () => {
        const response = await axios.post<{
          id: number;
          source_id: number;
          platform: 'Android' | 'iOS' | null;
        }>(
          `${this.URL}/app/${sourceId}/reuse`,
          {},
          {
            headers: {
              'Content-Type': 'application/json',
              'User-Agent': utils.getUserAgent(),
            },
            auth: {
              username: this.credentials.userName,
              password: this.credentials.accessKey,
            },
          },
        );
        return response.data;
      },
    ).catch(async (error) => {
      throw await this.handleErrorWithDiagnostics(
        error,
        `Failed to reuse the app of project ${sourceId}`,
      );
    });

    this.appId = data.id;
    if (!this.options.platformName) {
      if (!data.platform) {
        throw new TestingBotError(
          `Could not determine the platform of project ${sourceId}. Pass --platform Android|iOS.`,
        );
      }
      this.detectedPlatform = data.platform;
    }
  }

  private async uploadApp() {
    if (this.options.appBinaryId != null) {
      await this.reuseApp(this.options.appBinaryId);
      return true;
    }

    let appPath = this.appPath;
    const ext = appExtension(appPath);
    let tempZipDir: string | null = null;

    // If .app bundle (directory), zip it first
    if (ext === '.app') {
      const stat = await fs.promises.stat(appPath);
      if (stat.isDirectory()) {
        if (!this.options.quiet) {
          logger.info('Zipping .app bundle for upload');
        }
        const zipped = await this.zipAppBundle(appPath);
        tempZipDir = zipped.tmpDir;
        appPath = zipped.zipPath;
      }
    }

    try {
      let contentType:
        | 'application/vnd.android.package-archive'
        | 'application/octet-stream'
        | 'application/zip';
      if (ext === '.apk') {
        contentType = 'application/vnd.android.package-archive';
      } else if (ext === '.ipa') {
        contentType = 'application/octet-stream';
      } else if (ext === '.zip' || ext === '.app') {
        // .app bundles are zipped, so use application/zip
        contentType = 'application/zip';
      } else {
        contentType = 'application/octet-stream';
      }

      if (!this.options.ignoreChecksumCheck) {
        const checksum = await this.upload.calculateChecksum(appPath);
        const existingApp = await this.checkAppChecksum(checksum);

        if (existingApp) {
          this.appId = existingApp.id;
          if (!this.options.quiet) {
            const size = await fs.promises
              .stat(appPath)
              .then((st) => this.upload.formatFileSize(st.size))
              .catch(() => undefined);
            logger.info(
              `  ${pc.green('✔')} App unchanged since its last upload: reusing it${size ? pc.dim(` (skipped ${size})`) : ''}`,
            );
          }
          return true;
        }
      }

      if (!this.options.quiet) {
        logger.info('Uploading Maestro App');
      }

      const result = await this.upload.upload({
        filePath: appPath,
        url: `${this.URL}/app`,
        credentials: this.credentials,
        contentType,
        showProgress: !this.options.quiet,
        validateZipFormat: true,
      });

      this.appId = result.id;

      return true;
    } finally {
      if (tempZipDir) {
        await fs.promises
          .rm(tempZipDir, { recursive: true, force: true })
          .catch((err) => {
            logger.debug(
              `Failed to clean up temporary app zip dir ${tempZipDir}: ${err instanceof Error ? err.message : err}`,
            );
          });
      }
    }
  }

  private static isOtherAppUrl(value: string): boolean {
    return (
      value.startsWith('tb://') ||
      value.startsWith('http://') ||
      value.startsWith('https://')
    );
  }

  private async uploadOtherApps(): Promise<void> {
    const others = this.options.otherApps;
    if (!others || others.length === 0) return;

    const uploadable = others.filter((v) => !Maestro.isOtherAppUrl(v));
    if (!this.options.quiet) {
      if (uploadable.length > 0) {
        logger.info(`Uploading ${uploadable.length} other app(s)`);
      } else {
        logger.info(`Using ${others.length} other app URL(s)`);
      }
    }

    for (let i = 0; i < others.length; i++) {
      const entry = others[i];

      if (Maestro.isOtherAppUrl(entry)) {
        if (!this.options.quiet) {
          logger.info(`  [${i + 1}/${others.length}] ${entry} (URL)`);
        }
        this.otherAppUrls.push(entry);
        continue;
      }

      const ext = path.extname(entry).toLowerCase();
      const contentType =
        ext === '.apk'
          ? 'application/vnd.android.package-archive'
          : ext === '.ipa'
            ? 'application/octet-stream'
            : ext === '.zip' || ext === '.app'
              ? 'application/zip'
              : 'application/octet-stream';

      if (!this.options.quiet) {
        logger.info(`  [${i + 1}/${others.length}] ${path.basename(entry)}`);
      }

      const result = await this.upload.upload({
        filePath: entry,
        url: `${this.URL}/other-apps`,
        credentials: this.credentials,
        contentType,
        showProgress: !this.options.quiet,
        validateZipFormat: ext === '.zip' || ext === '.app',
      });

      if (!result.app_url) {
        throw new TestingBotError(
          `Other-app upload returned no app_url for ${entry}`,
        );
      }
      this.otherAppUrls.push(result.app_url);
    }
  }

  /**
   * Zip a .app bundle directory into a temporary zip file
   */
  private async zipAppBundle(
    appPath: string,
  ): Promise<{ zipPath: string; tmpDir: string }> {
    const appName = path.basename(appPath);
    const tmpDir = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), 'testingbot-app-'),
    );
    const zipPath = path.join(tmpDir, `${appName}.zip`);

    return new Promise((resolve, reject) => {
      const output = fs.createWriteStream(zipPath);
      const archive = archiver('zip', { zlib: { level: 9 } });

      output.on('close', () => resolve({ zipPath, tmpDir }));
      output.on('error', (err) => reject(err));
      archive.on('error', (err) => reject(err));

      archive.pipe(output);
      // Add the .app directory with its name preserved
      archive.directory(appPath, appName);
      archive.finalize();
    });
  }

  private async checkAppChecksum(
    checksum: string,
  ): Promise<{ id: number } | null> {
    try {
      const response = await axios.post(
        `${this.URL}/app/checksum`,
        { checksum },
        {
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': utils.getUserAgent(),
          },
          auth: {
            username: this.credentials.userName,
            password: this.credentials.accessKey,
          },
        },
      );

      const latestVersion = response.headers?.['x-testingbotctl-version'];
      utils.checkForUpdate(latestVersion);

      const result = response.data;
      if (result.app_exists && result.id) {
        return { id: result.id };
      }

      return null;
    } catch {
      // If checksum check fails, proceed with upload
      return null;
    }
  }

  /**
   * Collect and resolve all flow files, their dependencies, and determine the
   * base directory for the zip structure. This is shared by both uploadFlows
   * and the dry-run path.
   *
   * Returns null if the input is a single .zip file (direct upload, no processing).
   */
  async collectFlows(): Promise<{
    allFlowFiles: string[];
    // Subset of allFlowFiles that will each execute as a standalone flow (i.e.
    // not pulled in solely as a runFlow/runScript/addMedia dependency).
    topLevelFlowFiles: string[];
    baseDir: string | undefined;
  } | null> {
    const flowsPaths = this.options.flows;

    // Special case: single zip file - no processing needed
    if (flowsPaths.length === 1) {
      const singlePath = flowsPaths[0];
      const stat = await fs.promises.stat(singlePath).catch(() => null);
      if (stat?.isFile() && path.extname(singlePath).toLowerCase() === '.zip') {
        return null;
      }
    }

    // Collect all flow files from all paths
    const allFlowFiles: string[] = [];
    const baseDirs: string[] = [];

    for (const flowsPath of flowsPaths) {
      const stat = await fs.promises.stat(flowsPath).catch(() => null);

      if (stat?.isFile()) {
        const ext = path.extname(flowsPath).toLowerCase();
        if (ext === '.yaml' || ext === '.yml') {
          allFlowFiles.push(flowsPath);
        } else if (ext === '.zip') {
          throw new TestingBotError(
            `Cannot combine .zip files with other flow paths. Use a single .zip file or provide directories/patterns.`,
          );
        } else {
          throw new TestingBotError(
            `Invalid flow file format. Expected .yaml, .yml, or .zip, got ${ext}`,
          );
        }
      } else if (stat?.isDirectory()) {
        // Directory of flows
        const flowFiles = await this.discoverFlows(flowsPath);
        if (flowFiles.length === 0 && flowsPaths.length === 1) {
          throw new TestingBotError(
            `No flow files (.yaml, .yml) found in directory ${flowsPath}`,
          );
        }
        allFlowFiles.push(...flowFiles);
        baseDirs.push(flowsPath);
      } else {
        // Treat as glob pattern
        const flowFiles = await glob(flowsPath);
        const yamlFiles = flowFiles.filter((f) => {
          const ext = path.extname(f).toLowerCase();
          return ext === '.yaml' || ext === '.yml';
        });
        if (yamlFiles.length === 0 && flowsPaths.length === 1) {
          throw new TestingBotError(
            `No flow files found matching pattern ${flowsPath}`,
          );
        }
        allFlowFiles.push(...yamlFiles);
      }
    }

    const excluded = await this.applyFlowExclusions(allFlowFiles);

    if (allFlowFiles.length === 0) {
      throw new TestingBotError(
        excluded > 0
          ? `--exclude-flows removed every flow (${excluded} excluded); nothing left to run`
          : `No flow files (.yaml, .yml) found in the provided paths`,
      );
    }

    // Determine base directory for zip structure
    // If we have a single directory, use it as base; otherwise try to find the Maestro project root
    let baseDir = baseDirs.length === 1 ? baseDirs[0] : undefined;

    // When individual files are passed (not a directory), search ancestor directories
    // for config.yaml to find the Maestro project root. This ensures the zip preserves
    // the full directory structure needed for relative runFlow paths (e.g., ../../screens/).
    if (!baseDir && allFlowFiles.length > 0) {
      const projectRoot = await this.findMaestroProjectRoot(allFlowFiles);
      if (projectRoot) {
        baseDir = projectRoot.dir;
        // Include config.yaml and discover its dependencies
        const configResolved = path.resolve(projectRoot.configPath);
        if (!allFlowFiles.some((f) => path.resolve(f) === configResolved)) {
          allFlowFiles.push(projectRoot.configPath);
        }
      }
    }

    // Snapshot the set of top-level flow files (the ones that will each be
    // executed as a standalone flow) before dependency discovery expands the
    // list with runFlow/runScript/addMedia targets. Used to warn when a flow
    // is both passed as a top-level flow AND pulled in via runFlow by another
    // top-level flow — Maestro has no notion of a "subflow-only" file, so it
    // runs twice.
    const topLevelFlowFiles = allFlowFiles.filter((f) => {
      const ext = path.extname(f).toLowerCase();
      return (ext === '.yaml' || ext === '.yml') && !this.isConfigFile(f);
    });

    // Discover dependencies (addMedia, runScript, runFlow, etc.) for all flow files
    // This ensures referenced files are included even when individual YAML files are passed
    const allFilesSet = new Set(allFlowFiles.map((f) => path.resolve(f)));
    for (const flowFile of [...allFlowFiles]) {
      const ext = path.extname(flowFile).toLowerCase();
      if (ext === '.yaml' || ext === '.yml') {
        const deps = await this.discoverDependencies(
          flowFile,
          baseDir || path.dirname(flowFile),
        );
        for (const dep of deps) {
          const resolved = path.resolve(dep);
          if (!allFilesSet.has(resolved)) {
            allFilesSet.add(resolved);
            allFlowFiles.push(dep);
          }
        }
      }
    }

    // Apply --include-tags / --exclude-tags filtering: drop flow files whose
    // frontmatter tags don't match, and drop dependencies orphaned as a result.
    const configTags = baseDir
      ? await this.loadConfigTags(baseDir)
      : { includeTags: undefined, excludeTags: undefined };
    const effectiveIncludeTags =
      this.options.includeTags ?? configTags.includeTags;
    const effectiveExcludeTags =
      this.options.excludeTags ?? configTags.excludeTags;
    const filtered = await this.filterFlowsByTags(
      allFlowFiles,
      baseDir,
      effectiveIncludeTags,
      effectiveExcludeTags,
    );
    if (filtered !== allFlowFiles) {
      allFlowFiles.length = 0;
      allFlowFiles.push(...filtered);
    }

    // includedPaths from config.yaml: files the flows reference in ways the
    // dependency scan cannot follow. Added after tag filtering so they stay.
    if (baseDir) {
      for (const file of await this.collectIncludedPaths(baseDir)) {
        const resolved = path.resolve(file);
        if (!allFilesSet.has(resolved)) {
          allFilesSet.add(resolved);
          allFlowFiles.push(file);
        }
      }
    }

    if (!this.options.quiet) {
      this.logIncludedFiles(allFlowFiles, topLevelFlowFiles, baseDir);

      // Show info about potential slow execution on specific real devices
      utils.showRealDeviceFlowsInfo({
        realDevice: this.options.realDevice,
        device: this.options.device,
        version: this.options.version,
        flowCount: allFlowFiles
          .filter((f) => f.endsWith('.yaml') || f.endsWith('.yml'))
          .filter((f) => !this.isConfigFile(f)).length,
        shardSplit: this.options.shardSplit,
      });
    }

    // Check for missing file references and warn the user
    const missingReferences = await this.findMissingReferences(
      allFlowFiles,
      allFlowFiles,
    );
    if (!this.options.quiet && missingReferences.length > 0) {
      this.logMissingReferences(missingReferences, baseDir);
    }

    // Warn about flows that will execute twice: a top-level flow that is also
    // referenced via runFlow by another top-level flow runs once standalone and
    // once as a subflow.
    if (!this.options.quiet) {
      const duplicates =
        await this.findDuplicateFlowReferences(topLevelFlowFiles);
      if (duplicates.length > 0) {
        this.logDuplicateFlowReferences(duplicates, baseDir);
      }
    }

    // Only report top-level flows that survived tag filtering.
    const finalFlowFileSet = new Set(allFlowFiles.map((f) => path.resolve(f)));
    const survivingTopLevel = topLevelFlowFiles.filter((f) =>
      finalFlowFileSet.has(path.resolve(f)),
    );

    // Every flow the user asked for was dropped by tag filtering and only its
    // runFlow dependencies are left. filterFlowsByTags cannot catch this: it
    // sees those dependencies as flows (subflows carry no tags, so they always
    // survive an excludeTags filter) and stays quiet. Uploading the zip anyway
    // ships a bundle of helpers, and the run executes nothing.
    if (survivingTopLevel.length === 0) {
      // topLevelFlowFiles is empty from the start when the paths held no
      // runnable flow at all (e.g. only a config.yaml), which the tag filters
      // are not to blame for.
      if (topLevelFlowFiles.length === 0) {
        throw new TestingBotError(
          `No flows to run: the paths you passed contain no runnable flow files, only a Maestro config file.`,
        );
      }
      const dropped = topLevelFlowFiles
        .map((f) => path.relative(baseDir ?? process.cwd(), f))
        .join(', ');
      throw new TestingBotError(
        `No flows left to run: every flow you passed was excluded by the tag filters (--include-tags / --exclude-tags, or includeTags / excludeTags in config.yaml). Excluded: ${dropped}`,
      );
    }

    return { allFlowFiles, topLevelFlowFiles: survivingTopLevel, baseDir };
  }

  /**
   * Checks the flows that will run, and the flows they run with runFlow, for
   * mistakes Maestro would refuse. A single .zip is not looked into.
   */
  private async checkFlowSyntax(flows: CollectedFlows | null): Promise<void> {
    if (!flows || process.env.TESTINGBOT_SKIP_FLOW_CHECK) return;
    const queue = flows.topLevelFlowFiles.map((file) => path.resolve(file));
    const seen = new Set(queue);
    const errors: string[] = [];
    for (const file of queue) {
      const text = await fs.promises.readFile(file, 'utf-8').catch(() => null);
      // Missing files have their own warning.
      if (text === null) continue;
      const check = checkFlow(text, this.options.maestroVersion);
      const relative = path.relative(process.cwd(), file);
      const shown = relative.startsWith('..') ? file : relative;
      check.problems.sort((a, b) => a.line - b.line || a.column - b.column);
      for (const { line, column, message, severity } of check.problems) {
        const problem = `${shown}:${line}:${column} ${message}`;
        if (severity === 'error') errors.push(problem);
        else logger.warn(problem);
      }
      for (const reference of check.flowReferences) {
        const target = path.resolve(path.dirname(file), reference);
        if (!seen.has(target)) {
          seen.add(target);
          queue.push(target);
        }
      }
    }
    if (errors.length > 0) {
      throw new TestingBotError(
        [
          `Found ${errors.length} problem${errors.length === 1 ? '' : 's'} in your flows:`,
          ...errors.map((error) => `  ${error}`),
          'Set TESTINGBOT_SKIP_FLOW_CHECK=1 to skip this check.',
        ].join('\n'),
      );
    }
  }

  private async uploadFlows(collected?: CollectedFlows | null) {
    const result =
      collected === undefined ? await this.collectFlows() : collected;

    if (result === null) {
      // Single zip file - upload directly
      const zipPath = this.options.flows[0];
      await this.upload.upload({
        filePath: zipPath,
        url: `${this.URL}/${this.appId}/tests`,
        credentials: this.credentials,
        contentType: 'application/zip',
        showProgress: !this.options.quiet,
        validateZipFormat: true,
      });
      return true;
    }

    const { allFlowFiles, baseDir, topLevelFlowFiles } = result;
    this.uploadedFlowCount = topLevelFlowFiles.length;
    const { zipPath, tmpDir } = await this.createFlowsZip(
      allFlowFiles,
      baseDir,
    );

    try {
      await this.upload.upload({
        filePath: zipPath,
        url: `${this.URL}/${this.appId}/tests`,
        credentials: this.credentials,
        contentType: 'application/zip',
        showProgress: !this.options.quiet,
      });
    } finally {
      await fs.promises
        .rm(tmpDir, { recursive: true, force: true })
        .catch((err) => {
          logger.debug(
            `Failed to clean up temporary flows zip dir ${tmpDir}: ${err instanceof Error ? err.message : err}`,
          );
        });
    }

    return true;
  }

  /**
   * Search ancestor directories of the given flow files for a Maestro config file
   * (config.yaml or config.yml). This identifies the project root so the zip
   * preserves the directory structure needed for relative paths like ../../screens/.
   */
  /**
   * Drops flows matched by --exclude-flows from `files` in place. Entries may
   * be files, directories (everything beneath is excluded) or glob patterns.
   * Returns how many files were removed. Runs before dependency discovery, so
   * an excluded flow that another flow still runFlow's is bundled as a
   * subflow but never executes on its own.
   */
  private async applyFlowExclusions(files: string[]): Promise<number> {
    const patterns = this.options.excludeFlows ?? [];
    if (patterns.length === 0) return 0;

    const excludedFiles = new Set<string>();
    const excludedDirs: string[] = [];
    for (const pattern of patterns) {
      if (/[*?[\]{}]/.test(pattern)) {
        for (const match of await glob(pattern)) {
          excludedFiles.add(path.resolve(match));
        }
        continue;
      }
      const resolved = path.resolve(pattern);
      const stat = await fs.promises.stat(resolved).catch(() => null);
      if (stat?.isDirectory()) excludedDirs.push(resolved + path.sep);
      else excludedFiles.add(resolved);
    }

    const before = files.length;
    const kept = files.filter((file) => {
      const resolved = path.resolve(file);
      return (
        !excludedFiles.has(resolved) &&
        !excludedDirs.some((dir) => resolved.startsWith(dir))
      );
    });
    files.splice(0, files.length, ...kept);

    const removed = before - kept.length;
    if (removed > 0 && !this.options.quiet) {
      logger.info(`Excluded ${removed} flow file(s) via --exclude-flows`);
    }
    return removed;
  }

  private async findMaestroProjectRoot(
    flowFiles: string[],
  ): Promise<{ dir: string; configPath: string } | null> {
    // Start from the first flow file and walk up
    const startDir = path.dirname(path.resolve(flowFiles[0]));
    const rootDir = path.parse(startDir).root;

    let currentDir = startDir;
    while (currentDir !== rootDir) {
      for (const configName of ['config.yaml', 'config.yml']) {
        const candidatePath = path.join(currentDir, configName);
        try {
          await fs.promises.access(candidatePath);
          return { dir: currentDir, configPath: candidatePath };
        } catch {
          // Config not found here, keep searching
        }
      }
      currentDir = path.dirname(currentDir);
    }

    return null;
  }

  private async discoverFlows(directory: string): Promise<string[]> {
    const entries = await fs.promises.readdir(directory, {
      withFileTypes: true,
    });

    const flowFiles: string[] = [];
    let configPath: string | null = null;
    let config: MaestroConfig | null = null;

    // If a custom config file is specified, use it; otherwise check for config.yaml or config.yml
    const configCandidates = this.options.configFile
      ? [path.resolve(this.options.configFile)]
      : [
          path.join(directory, 'config.yaml'),
          path.join(directory, 'config.yml'),
        ];

    for (const candidatePath of configCandidates) {
      try {
        const configContent = await fs.promises.readFile(
          candidatePath,
          'utf-8',
        );
        config = yaml.load(configContent) as MaestroConfig;
        configPath = candidatePath;
        break; // Use the first config file found
      } catch {
        // Config file doesn't exist, try next
      }
    }

    // If config specifies flows, use those. As in Maestro, a leading "!"
    // excludes (e.g. "!calculator/wip_*.yaml"), and only flow YAML counts:
    // "calculator/*" also matches scripts and media, which are bundled as
    // dependencies below but never run on their own.
    if (config?.flows && config.flows.length > 0) {
      const include = config.flows.filter((p) => !p.startsWith('!'));
      const ignore = config.flows
        .filter((p) => p.startsWith('!'))
        .map((p) => p.slice(1));
      for (const flowPattern of include) {
        const matches = await glob(flowPattern, {
          cwd: directory,
          ignore,
          absolute: true,
          nodir: true,
        });
        for (const match of matches.sort()) {
          const ext = path.extname(match).toLowerCase();
          if (
            (ext === '.yaml' || ext === '.yml') &&
            !this.isConfigFile(match) &&
            !flowFiles.includes(match)
          ) {
            flowFiles.push(match);
          }
        }
      }
    } else {
      // Otherwise, get all yaml files in the directory (not subdirectories)
      for (const entry of entries) {
        if (entry.isFile()) {
          const ext = path.extname(entry.name).toLowerCase();
          if (
            (ext === '.yaml' || ext === '.yml') &&
            !this.isConfigFile(entry.name)
          ) {
            flowFiles.push(path.join(directory, entry.name));
          }
        }
      }
    }

    // Only the flows that run on their own. Their runFlow / runScript /
    // addMedia dependencies are added by the caller after it has taken the
    // top-level snapshot; adding them here made every subflow count as a
    // "flow that will run" and set off the duplicate-flow warning.
    const allFiles = new Set(flowFiles);

    // Include config file if it exists
    if (configPath) {
      allFiles.add(configPath);
    }

    return Array.from(allFiles);
  }

  private async discoverDependencies(
    flowFile: string,
    baseDir: string,
    visited: Set<string> = new Set(),
  ): Promise<string[]> {
    // Normalize path to handle different relative path references to same file
    const normalizedFlowFile = path.resolve(flowFile);

    // Prevent circular dependencies
    if (visited.has(normalizedFlowFile)) {
      return [];
    }
    visited.add(normalizedFlowFile);

    const dependencies: string[] = [];

    try {
      const content = await fs.promises.readFile(flowFile, 'utf-8');

      // Maestro YAML files can have front matter (metadata) followed by ---
      // and then the actual flow steps. Use loadAll to handle both cases.
      const documents: unknown[] = [];
      yaml.loadAll(content, (doc) => documents.push(doc));

      for (const flowData of documents) {
        if (flowData !== null && typeof flowData === 'object') {
          const deps = await this.extractPathsFromValue(
            flowData,
            flowFile,
            baseDir,
            visited,
          );
          dependencies.push(...deps);
        }
      }
    } catch {
      // Ignore parsing errors
    }

    return dependencies;
  }

  /**
   * Check if a file path is a Maestro config file (config.yaml or config.yml)
   */
  private isConfigFile(filePath: string): boolean {
    const basename = path.basename(filePath);
    if (basename === 'config.yaml' || basename === 'config.yml') {
      return true;
    }
    if (this.options.configFile) {
      return basename === path.basename(this.options.configFile);
    }
    return false;
  }

  private async readFlowTags(flowFile: string): Promise<string[]> {
    try {
      const content = await fs.promises.readFile(flowFile, 'utf-8');
      const documents: unknown[] = [];
      yaml.loadAll(content, (doc) => documents.push(doc));
      for (const doc of documents) {
        if (doc !== null && typeof doc === 'object' && !Array.isArray(doc)) {
          const tags = (doc as Record<string, unknown>).tags;
          if (Array.isArray(tags)) {
            return tags.filter((t): t is string => typeof t === 'string');
          }
          return [];
        }
      }
    } catch {
      // ignore
    }
    return [];
  }

  /**
   * Files matched by `includedPaths` in the Maestro project's config file.
   * Globs resolve against the config file's directory; matches outside
   * baseDir are skipped, since the bundle is rooted there.
   */
  private async collectIncludedPaths(baseDir: string): Promise<string[]> {
    const config = await this.readProjectConfig(baseDir);
    const patterns = Array.isArray(config?.parsed?.includedPaths)
      ? config.parsed.includedPaths.filter(
          (p): p is string => typeof p === 'string',
        )
      : [];
    if (!config || patterns.length === 0) return [];

    const configDir = path.dirname(config.path);
    const root = path.resolve(baseDir);
    const files: string[] = [];
    for (const pattern of patterns) {
      const matches = await glob(pattern, {
        cwd: configDir,
        absolute: true,
        nodir: true,
      });
      if (matches.length === 0 && !this.options.quiet) {
        logger.warn(`includedPaths: "${pattern}" matched no files`);
      }
      for (const match of matches.sort()) {
        const relative = path.relative(root, match);
        if (relative.startsWith('..') || path.isAbsolute(relative)) {
          if (!this.options.quiet) {
            logger.warn(
              `includedPaths: skipping ${match}, which is outside ${baseDir}`,
            );
          }
          continue;
        }
        files.push(match);
      }
    }
    return files;
  }

  /** Path and parsed content of the project's config file, if any. */
  private async readProjectConfig(
    baseDir: string,
  ): Promise<{ path: string; parsed: MaestroConfig | null } | null> {
    const candidates = this.options.configFile
      ? [path.resolve(this.options.configFile)]
      : [path.join(baseDir, 'config.yaml'), path.join(baseDir, 'config.yml')];

    for (const candidate of candidates) {
      try {
        const content = await fs.promises.readFile(candidate, 'utf-8');
        return {
          path: candidate,
          parsed: yaml.load(content) as MaestroConfig | null,
        };
      } catch {
        // try next candidate
      }
    }
    return null;
  }

  /**
   * Load includeTags / excludeTags declared in the Maestro project's
   * config.yaml (or config.yml). Returns undefined fields when no config
   * exists or the values are not arrays.
   */
  private async loadConfigTags(
    baseDir: string,
  ): Promise<{ includeTags?: string[]; excludeTags?: string[] }> {
    const parsed = (await this.readProjectConfig(baseDir))?.parsed;
    if (!parsed || typeof parsed !== 'object') return {};
    const include = Array.isArray(parsed.includeTags)
      ? parsed.includeTags.filter((t): t is string => typeof t === 'string')
      : undefined;
    const exclude = Array.isArray(parsed.excludeTags)
      ? parsed.excludeTags.filter((t): t is string => typeof t === 'string')
      : undefined;
    return { includeTags: include, excludeTags: exclude };
  }

  private async filterFlowsByTags(
    allFlowFiles: string[],
    baseDir: string | undefined,
    includeTagsArg?: string[],
    excludeTagsArg?: string[],
  ): Promise<string[]> {
    const includeTags = includeTagsArg ?? [];
    const excludeTags = excludeTagsArg ?? [];
    const hasInclude = includeTags.length > 0;
    const hasExclude = excludeTags.length > 0;
    if (!hasInclude && !hasExclude) {
      return allFlowFiles;
    }

    const yamlFlows: string[] = [];
    const configFiles: string[] = [];
    for (const f of allFlowFiles) {
      const ext = path.extname(f).toLowerCase();
      if (ext === '.yaml' || ext === '.yml') {
        if (this.isConfigFile(f)) {
          configFiles.push(f);
        } else {
          yamlFlows.push(f);
        }
      }
    }

    const keptYamlFlows: string[] = [];
    for (const flowFile of yamlFlows) {
      const tags = await this.readFlowTags(flowFile);
      if (hasInclude && !tags.some((t) => includeTags.includes(t))) {
        continue;
      }
      if (hasExclude && tags.some((t) => excludeTags.includes(t))) {
        continue;
      }
      keptYamlFlows.push(flowFile);
    }

    if (keptYamlFlows.length === 0) {
      throw new TestingBotError(
        `No flow files match the provided tag filters (--include-tags / --exclude-tags)`,
      );
    }

    const keptResolved = new Set<string>(
      [...keptYamlFlows, ...configFiles].map((f) => path.resolve(f)),
    );
    for (const flowFile of keptYamlFlows) {
      const deps = await this.discoverDependencies(
        flowFile,
        baseDir || path.dirname(flowFile),
      );
      for (const dep of deps) {
        keptResolved.add(path.resolve(dep));
      }
    }

    return allFlowFiles.filter((f) => keptResolved.has(path.resolve(f)));
  }

  /**
   * Check if a string looks like a file path (relative path with extension)
   */
  private looksLikePath(value: string): boolean {
    // Must be a relative path (starts with . or contains a path separator)
    const isRelative =
      value.startsWith('./') ||
      value.startsWith('../') ||
      value.startsWith('.\\') ||
      value.startsWith('..\\');
    const hasPathSeparator = value.includes('/') || value.includes('\\');

    // Must have a file extension
    const hasExtension = /\.[a-zA-Z0-9]+$/.test(value);

    // Exclude URLs
    const isUrl =
      value.startsWith('http://') ||
      value.startsWith('https://') ||
      value.startsWith('file://');

    // Exclude template variables that are just ${...}
    const isOnlyVariable = /^\$\{[^}]+\}$/.test(value);

    return (
      (isRelative || hasPathSeparator) &&
      hasExtension &&
      !isUrl &&
      !isOnlyVariable
    );
  }

  /**
   * Try to add a file path as a dependency if it exists
   */
  private async tryAddDependency(
    filePath: string,
    flowFile: string,
    baseDir: string,
    dependencies: string[],
    visited: Set<string>,
  ): Promise<void> {
    const depPath = path.resolve(path.dirname(flowFile), filePath);

    // Check if already added (handles deduplication for non-YAML files)
    // YAML files are tracked by discoverDependencies to handle circular refs
    if (visited.has(depPath)) {
      return;
    }

    try {
      await fs.promises.access(depPath);
      dependencies.push(depPath);

      // If it's a YAML file, recursively discover its dependencies
      // discoverDependencies will add it to visited to prevent circular refs
      const ext = path.extname(depPath).toLowerCase();
      if (ext === '.yaml' || ext === '.yml') {
        const nestedDeps = await this.discoverDependencies(
          depPath,
          baseDir,
          visited,
        );
        dependencies.push(...nestedDeps);
      } else {
        // For non-YAML files, add to visited here to prevent duplicates
        visited.add(depPath);
      }
    } catch {
      // File doesn't exist, skip it
    }
  }

  /**
   * Recursively extract file paths from any value in the YAML structure
   */
  private async extractPathsFromValue(
    value: unknown,
    flowFile: string,
    baseDir: string,
    visited: Set<string>,
  ): Promise<string[]> {
    const dependencies: string[] = [];

    if (typeof value === 'string') {
      // Check if this string looks like a file path
      if (this.looksLikePath(value)) {
        await this.tryAddDependency(
          value,
          flowFile,
          baseDir,
          dependencies,
          visited,
        );
      }
    } else if (Array.isArray(value)) {
      // Recursively check array elements
      for (const item of value) {
        const deps = await this.extractPathsFromValue(
          item,
          flowFile,
          baseDir,
          visited,
        );
        dependencies.push(...deps);
      }
    } else if (value !== null && typeof value === 'object') {
      const obj = value as Record<string, unknown>;

      // Track which keys we've handled specially to avoid double-processing
      const handledKeys = new Set<string>();

      // Handle known Maestro commands that reference files
      // These should always be treated as file paths, even without path separators

      // runScript: can be string or { file: "..." }
      if ('runScript' in obj) {
        handledKeys.add('runScript');
        const runScript = obj.runScript;
        const scriptFile =
          typeof runScript === 'string'
            ? runScript
            : (runScript as Record<string, unknown>)?.file;
        if (typeof scriptFile === 'string') {
          await this.tryAddDependency(
            scriptFile,
            flowFile,
            baseDir,
            dependencies,
            visited,
          );
        }
      }

      // runFlow: can be string or { file: "...", commands: [...] }
      if ('runFlow' in obj) {
        handledKeys.add('runFlow');
        const runFlow = obj.runFlow;
        const flowRef =
          typeof runFlow === 'string'
            ? runFlow
            : (runFlow as Record<string, unknown>)?.file;
        if (typeof flowRef === 'string') {
          await this.tryAddDependency(
            flowRef,
            flowFile,
            baseDir,
            dependencies,
            visited,
          );
        }
        // Recurse into runFlow for inline commands
        if (typeof runFlow === 'object' && runFlow !== null) {
          const deps = await this.extractPathsFromValue(
            runFlow,
            flowFile,
            baseDir,
            visited,
          );
          dependencies.push(...deps);
        }
      }

      // addMedia: can be string or array of strings
      if ('addMedia' in obj) {
        handledKeys.add('addMedia');
        const addMedia = obj.addMedia;
        const mediaFiles = Array.isArray(addMedia) ? addMedia : [addMedia];
        for (const mediaFile of mediaFiles) {
          if (typeof mediaFile === 'string') {
            await this.tryAddDependency(
              mediaFile,
              flowFile,
              baseDir,
              dependencies,
              visited,
            );
          }
        }
      }

      // assertScreenshot: baseline image, string or { path: "..." }. Maestro
      // adds .png when the path does not end in it, so try that name too.
      if ('assertScreenshot' in obj) {
        handledKeys.add('assertScreenshot');
        const assertScreenshot = obj.assertScreenshot;
        const baseline =
          typeof assertScreenshot === 'string'
            ? assertScreenshot
            : (assertScreenshot as Record<string, unknown>)?.path;
        if (typeof baseline === 'string') {
          const candidates = baseline.toLowerCase().endsWith('.png')
            ? [baseline]
            : [baseline, `${baseline}.png`];
          for (const candidate of candidates) {
            await this.tryAddDependency(
              candidate,
              flowFile,
              baseDir,
              dependencies,
              visited,
            );
          }
        }
      }

      // onFlowStart: array of commands in frontmatter
      if ('onFlowStart' in obj) {
        handledKeys.add('onFlowStart');
        const onFlowStart = obj.onFlowStart;
        if (Array.isArray(onFlowStart)) {
          const deps = await this.extractPathsFromValue(
            onFlowStart,
            flowFile,
            baseDir,
            visited,
          );
          dependencies.push(...deps);
        }
      }

      // onFlowComplete: array of commands in frontmatter
      if ('onFlowComplete' in obj) {
        handledKeys.add('onFlowComplete');
        const onFlowComplete = obj.onFlowComplete;
        if (Array.isArray(onFlowComplete)) {
          const deps = await this.extractPathsFromValue(
            onFlowComplete,
            flowFile,
            baseDir,
            visited,
          );
          dependencies.push(...deps);
        }
      }

      // Generic handling for any command with nested 'commands' array
      // This covers repeat, retry, doubleTapOn, longPressOn, and any future commands
      // that use the commands pattern
      if ('commands' in obj) {
        handledKeys.add('commands');
        const commands = obj.commands;
        if (Array.isArray(commands)) {
          const deps = await this.extractPathsFromValue(
            commands,
            flowFile,
            baseDir,
            visited,
          );
          dependencies.push(...deps);
        }
      }

      // Generic handling for 'file' property in any command (e.g., retry: { file: ... })
      if ('file' in obj && typeof obj.file === 'string') {
        handledKeys.add('file');
        await this.tryAddDependency(
          obj.file,
          flowFile,
          baseDir,
          dependencies,
          visited,
        );
      }

      // Recursively check remaining object properties for nested structures
      // Skip config-only keys that contain path-like strings but aren't runtime
      // file dependencies (e.g., executionOrder.flowsOrder, flows glob patterns)
      const configOnlyKeys = new Set([
        'executionOrder',
        'flows',
        'tags',
        'includeTags',
        'excludeTags',
        'env',
        'includedPaths',
      ]);

      for (const [key, propValue] of Object.entries(obj)) {
        if (!handledKeys.has(key) && !configOnlyKeys.has(key)) {
          const deps = await this.extractPathsFromValue(
            propValue,
            flowFile,
            baseDir,
            visited,
          );
          dependencies.push(...deps);
        }
      }
    }

    return dependencies;
  }

  /**
   * Find all file references in flow files that don't exist on disk.
   * This validates that all referenced files (runScript, runFlow, addMedia, etc.)
   * will be included in the zip.
   */
  public async findMissingReferences(
    flowFiles: string[],
    allIncludedFiles: string[],
  ): Promise<MissingFileReference[]> {
    const missingReferences: MissingFileReference[] = [];
    const includedFilesSet = new Set(
      allIncludedFiles.map((f) => path.resolve(f)),
    );

    for (const flowFile of flowFiles) {
      const ext = path.extname(flowFile).toLowerCase();
      if (ext !== '.yaml' && ext !== '.yml') {
        continue;
      }

      try {
        const content = await fs.promises.readFile(flowFile, 'utf-8');
        const documents: unknown[] = [];
        yaml.loadAll(content, (doc) => documents.push(doc));

        for (const flowData of documents) {
          if (flowData !== null && typeof flowData === 'object') {
            const missing = await this.findMissingInValue(
              flowData,
              flowFile,
              includedFilesSet,
            );
            missingReferences.push(...missing);
          }
        }
      } catch {
        // Ignore parsing errors
      }
    }

    return missingReferences;
  }

  /**
   * Find flows that were passed as top-level flows (each executed standalone)
   * but are ALSO referenced via `runFlow` by another top-level flow. Maestro
   * has no notion of a "subflow-only" file, so such a flow runs twice: once
   * standalone and once per runFlow invocation. Returns the offending flows so
   * the user can be warned.
   */
  public async findDuplicateFlowReferences(
    topLevelFlowFiles: string[],
  ): Promise<DuplicateFlowReference[]> {
    const resolvedTopLevel = new Set(
      topLevelFlowFiles.map((f) => path.resolve(f)),
    );

    // Resolved-referenced-flow -> set of top-level flows referencing it.
    const referencedBy = new Map<string, Set<string>>();

    for (const flowFile of topLevelFlowFiles) {
      const resolvedFlowFile = path.resolve(flowFile);
      const refs = await this.extractRunFlowReferences(flowFile);
      for (const ref of refs) {
        // A flow referencing itself is a separate (recursive) concern.
        if (ref === resolvedFlowFile) {
          continue;
        }
        if (resolvedTopLevel.has(ref)) {
          let referrers = referencedBy.get(ref);
          if (!referrers) {
            referrers = new Set();
            referencedBy.set(ref, referrers);
          }
          referrers.add(resolvedFlowFile);
        }
      }
    }

    return Array.from(referencedBy.entries()).map(([referencedFlow, by]) => ({
      referencedFlow,
      referencedBy: Array.from(by),
    }));
  }

  /**
   * Extract the set of resolved absolute file paths referenced via `runFlow`
   * (including nested runFlow inside inline commands) in a single flow file.
   */
  private async extractRunFlowReferences(
    flowFile: string,
  ): Promise<Set<string>> {
    const refs = new Set<string>();
    const ext = path.extname(flowFile).toLowerCase();
    if (ext !== '.yaml' && ext !== '.yml') {
      return refs;
    }

    try {
      const content = await fs.promises.readFile(flowFile, 'utf-8');
      const documents: unknown[] = [];
      yaml.loadAll(content, (doc) => documents.push(doc));
      for (const doc of documents) {
        if (doc !== null && typeof doc === 'object') {
          this.collectRunFlowRefs(doc, flowFile, refs);
        }
      }
    } catch {
      // Ignore parsing errors; invalid/missing files are handled elsewhere.
    }

    return refs;
  }

  /**
   * Recursively collect resolved `runFlow` file references into `refs`.
   */
  private collectRunFlowRefs(
    value: unknown,
    flowFile: string,
    refs: Set<string>,
  ): void {
    if (Array.isArray(value)) {
      for (const item of value) {
        this.collectRunFlowRefs(item, flowFile, refs);
      }
      return;
    }
    if (value === null || typeof value !== 'object') {
      return;
    }

    const obj = value as Record<string, unknown>;
    if ('runFlow' in obj) {
      const runFlow = obj.runFlow;
      const flowRef =
        typeof runFlow === 'string'
          ? runFlow
          : (runFlow as Record<string, unknown>)?.file;
      if (typeof flowRef === 'string') {
        refs.add(path.resolve(path.dirname(flowFile), flowRef));
      }
      // runFlow with inline commands can nest further runFlow calls.
      if (typeof runFlow === 'object' && runFlow !== null) {
        this.collectRunFlowRefs(
          (runFlow as Record<string, unknown>).commands,
          flowFile,
          refs,
        );
      }
    }

    // Recurse into other keys (onFlowStart, onFlowComplete, step arrays, etc.).
    for (const [key, val] of Object.entries(obj)) {
      if (key === 'runFlow') {
        continue;
      }
      this.collectRunFlowRefs(val, flowFile, refs);
    }
  }

  /**
   * Log warnings for flows that will execute more than once (top-level flows
   * also invoked via runFlow by another top-level flow).
   */
  private logDuplicateFlowReferences(
    duplicates: DuplicateFlowReference[],
    baseDir?: string,
  ): void {
    if (duplicates.length === 0) {
      return;
    }

    const rel = (f: string): string =>
      baseDir ? path.relative(baseDir, f) : path.basename(f);

    logger.warn(
      pc.yellow(
        `Warning: ${duplicates.length} flow(s) will run more than once:`,
      ),
    );
    for (const dup of duplicates) {
      const referrers = dup.referencedBy.map(rel).join(', ');
      logger.warn(
        `  ${rel(dup.referencedFlow)} is passed as a top-level flow and is also called via runFlow by ${referrers}.`,
      );
    }
    logger.warn(
      'It will execute standalone AND as a subflow. If it is a shared/subflow, ' +
        'stop passing it as a top-level flow (it is still bundled automatically ' +
        'as a runFlow dependency), move it to a subdirectory, or exclude it with tags.',
    );
  }

  /**
   * Recursively find missing file references in a YAML value
   */
  /**
   * An assertScreenshot baseline counts as bundled when the path, or the path
   * plus .png, is included. A path with a ${...} variable cannot be resolved
   * up front; it counts when an included file fits it with any value in place
   * of each variable (which is what includedPaths in config.yaml is for).
   */
  private findMissingBaseline(
    baseline: string,
    flowFile: string,
    includedFiles: Set<string>,
  ): MissingFileReference | undefined {
    const resolvedPath = path.resolve(path.dirname(flowFile), baseline);
    const candidates = baseline.toLowerCase().endsWith('.png')
      ? [resolvedPath]
      : [resolvedPath, `${resolvedPath}.png`];

    if (!/\$\{[^}]+\}/.test(baseline)) {
      if (candidates.some((c) => includedFiles.has(c))) return undefined;
      return { flowFile, referencedFile: baseline, resolvedPath };
    }

    const patterns = candidates.map(
      (c) =>
        new RegExp(
          `^${c
            .split(/\$\{[^}]+\}/)
            .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
            .join('[^/\\\\]+')}$`,
        ),
    );
    for (const file of includedFiles) {
      if (patterns.some((re) => re.test(file))) return undefined;
    }
    return {
      flowFile,
      referencedFile: baseline,
      resolvedPath,
      hint: 'the path contains a variable, so list the baselines under includedPaths in config.yaml (e.g. "screenshots/**")',
    };
  }

  private async findMissingInValue(
    value: unknown,
    flowFile: string,
    includedFiles: Set<string>,
  ): Promise<MissingFileReference[]> {
    const missingReferences: MissingFileReference[] = [];

    if (typeof value === 'string') {
      if (this.looksLikePath(value)) {
        const resolvedPath = path.resolve(path.dirname(flowFile), value);
        if (!includedFiles.has(resolvedPath)) {
          missingReferences.push({
            flowFile,
            referencedFile: value,
            resolvedPath,
          });
        }
      }
    } else if (Array.isArray(value)) {
      for (const item of value) {
        const missing = await this.findMissingInValue(
          item,
          flowFile,
          includedFiles,
        );
        missingReferences.push(...missing);
      }
    } else if (value !== null && typeof value === 'object') {
      const obj = value as Record<string, unknown>;
      const handledKeys = new Set<string>();

      // Handle runScript - extract file reference but don't recurse
      // (runScript objects only contain file, env, when - no nested file refs)
      if ('runScript' in obj) {
        handledKeys.add('runScript');
        const runScript = obj.runScript;
        const scriptFile =
          typeof runScript === 'string'
            ? runScript
            : (runScript as Record<string, unknown>)?.file;
        if (typeof scriptFile === 'string') {
          const resolved = path.resolve(path.dirname(flowFile), scriptFile);
          if (!includedFiles.has(resolved)) {
            missingReferences.push({
              flowFile,
              referencedFile: scriptFile,
              resolvedPath: resolved,
            });
          }
        }
        // Don't recurse into runScript - it only has file, env, when (no nested file refs)
      }

      // Handle runFlow - extract file reference and recurse only into commands
      if ('runFlow' in obj) {
        handledKeys.add('runFlow');
        const runFlow = obj.runFlow;
        const flowRef =
          typeof runFlow === 'string'
            ? runFlow
            : (runFlow as Record<string, unknown>)?.file;
        if (typeof flowRef === 'string') {
          const resolved = path.resolve(path.dirname(flowFile), flowRef);
          if (!includedFiles.has(resolved)) {
            missingReferences.push({
              flowFile,
              referencedFile: flowRef,
              resolvedPath: resolved,
            });
          }
        }
        // Only recurse into 'commands' if present (for inline commands)
        if (
          typeof runFlow === 'object' &&
          runFlow !== null &&
          'commands' in (runFlow as Record<string, unknown>)
        ) {
          const commands = (runFlow as Record<string, unknown>).commands;
          if (Array.isArray(commands)) {
            const nestedMissing = await this.findMissingInValue(
              commands,
              flowFile,
              includedFiles,
            );
            missingReferences.push(...nestedMissing);
          }
        }
      }

      // Handle addMedia
      if ('addMedia' in obj) {
        handledKeys.add('addMedia');
        const addMedia = obj.addMedia;
        const mediaFiles = Array.isArray(addMedia) ? addMedia : [addMedia];
        for (const mediaFile of mediaFiles) {
          if (typeof mediaFile === 'string') {
            const resolved = path.resolve(path.dirname(flowFile), mediaFile);
            if (!includedFiles.has(resolved)) {
              missingReferences.push({
                flowFile,
                referencedFile: mediaFile,
                resolvedPath: resolved,
              });
            }
          }
        }
      }

      // Handle assertScreenshot baselines (string or { path })
      if ('assertScreenshot' in obj) {
        handledKeys.add('assertScreenshot');
        const assertScreenshot = obj.assertScreenshot;
        const baseline =
          typeof assertScreenshot === 'string'
            ? assertScreenshot
            : (assertScreenshot as Record<string, unknown>)?.path;
        if (typeof baseline === 'string') {
          const missing = this.findMissingBaseline(
            baseline,
            flowFile,
            includedFiles,
          );
          if (missing) missingReferences.push(missing);
        }
      }

      // Handle file property
      if ('file' in obj && typeof obj.file === 'string') {
        handledKeys.add('file');
        const resolved = path.resolve(path.dirname(flowFile), obj.file);
        if (!includedFiles.has(resolved)) {
          missingReferences.push({
            flowFile,
            referencedFile: obj.file,
            resolvedPath: resolved,
          });
        }
      }

      // Handle onFlowStart, onFlowComplete, commands
      for (const key of ['onFlowStart', 'onFlowComplete', 'commands']) {
        if (key in obj) {
          handledKeys.add(key);
          const nested = obj[key];
          if (Array.isArray(nested)) {
            const nestedMissing = await this.findMissingInValue(
              nested,
              flowFile,
              includedFiles,
            );
            missingReferences.push(...nestedMissing);
          }
        }
      }

      // Recursively check remaining properties
      // Skip config-only keys that contain path-like strings but aren't runtime
      // file dependencies (e.g., executionOrder.flowsOrder, flows glob patterns)
      const configOnlyKeys = new Set([
        'executionOrder',
        'flows',
        'tags',
        'includeTags',
        'excludeTags',
        'env',
        'includedPaths',
      ]);

      for (const [key, propValue] of Object.entries(obj)) {
        if (!handledKeys.has(key) && !configOnlyKeys.has(key)) {
          const nestedMissing = await this.findMissingInValue(
            propValue,
            flowFile,
            includedFiles,
          );
          missingReferences.push(...nestedMissing);
        }
      }
    }

    return missingReferences;
  }

  /**
   * Log warnings for missing file references
   */
  private logMissingReferences(
    missingReferences: MissingFileReference[],
    baseDir?: string,
  ): void {
    if (missingReferences.length === 0) {
      return;
    }

    logger.warn(`${missingReferences.length} referenced file(s) not found:`);

    for (const ref of missingReferences) {
      const flowRelative = baseDir
        ? path.relative(baseDir, ref.flowFile)
        : path.basename(ref.flowFile);
      logger.warn(
        `  In ${flowRelative}: ${ref.referencedFile}${ref.hint ? ` (${ref.hint})` : ''}`,
      );
    }

    logger.warn(
      'These files will not be included in the upload and may cause test failures.',
    );
  }

  private logIncludedFiles(
    files: string[],
    topLevelFlowFiles: string[],
    baseDir?: string,
  ): void {
    // Get relative paths for display
    const effectiveBase = baseDir || this.computeCommonDirectory(files);
    const relativePaths = files
      .map((f) => path.relative(effectiveBase, f))
      .sort();

    // Resolved paths of flows that will each run standalone, so we can tell
    // them apart from .yaml files that are only bundled as runFlow subflows.
    const topLevelSet = new Set(topLevelFlowFiles.map((f) => path.resolve(f)));

    // Group by file type. Flow YAML is split into "will run" vs "subflow
    // dependency" so a user can see at a glance which files actually execute.
    const groups: Record<string, string[]> = {
      'Flows that will run': [],
      'Bundled subflows (runFlow)': [],
      Scripts: [],
      'Media files': [],
      'Config files': [],
      Other: [],
    };

    for (const filePath of relativePaths) {
      const ext = path.extname(filePath).toLowerCase();
      if (ext === '.yaml' || ext === '.yml') {
        if (this.isConfigFile(filePath)) {
          groups['Config files'].push(filePath);
        } else {
          const resolved = path.resolve(effectiveBase, filePath);
          if (topLevelSet.has(resolved)) {
            groups['Flows that will run'].push(filePath);
          } else {
            groups['Bundled subflows (runFlow)'].push(filePath);
          }
        }
      } else if (ext === '.js' || ext === '.ts') {
        groups['Scripts'].push(filePath);
      } else if (
        ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.mp4', '.mov'].includes(ext)
      ) {
        groups['Media files'].push(filePath);
      } else {
        groups['Other'].push(filePath);
      }
    }

    logger.info(`Bundling ${files.length} files into flows.zip:`);
    for (const [groupName, groupFiles] of Object.entries(groups)) {
      if (groupFiles.length > 0) {
        logger.info(`  ${groupName} (${groupFiles.length}):`);
        // Show first 10 files, then summarize if more
        const displayFiles = groupFiles.slice(0, 10);
        for (const file of displayFiles) {
          logger.info(`    - ${file}`);
        }
        if (groupFiles.length > 10) {
          logger.info(`    ... and ${groupFiles.length - 10} more`);
        }
      }
    }
  }

  private async createFlowsZip(
    files: string[],
    baseDir?: string,
  ): Promise<{ zipPath: string; tmpDir: string }> {
    const tmpDir = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), 'maestro-'),
    );
    const zipPath = path.join(tmpDir, 'flows.zip');

    return new Promise((resolve, reject) => {
      const output = fs.createWriteStream(zipPath);
      const archive = archiver('zip', { zlib: { level: 9 } });

      output.on('close', () => resolve({ zipPath, tmpDir }));
      output.on('error', (err) => reject(err));
      archive.on('error', (err) => reject(err));

      archive.pipe(output);

      const effectiveBase = this.zipBaseDirectory(files, baseDir);

      for (const file of files) {
        archive.file(file, { name: this.archiveNameFor(file, effectiveBase) });
      }

      archive.finalize();
    });
  }

  /**
   * The --config file is the run's config.yaml, whatever it is called or
   * wherever it lives: Maestro on the device only reads config.yaml (or
   * config.yml) at the root of the flows. Shipped under its own name it was
   * run as a flow ("Config Field Required") and its env and tags were ignored.
   */
  private isCustomConfigFile(file: string): boolean {
    return (
      !!this.options.configFile &&
      path.resolve(file) === path.resolve(this.options.configFile)
    );
  }

  private archiveNameFor(file: string, effectiveBase: string): string {
    if (this.isCustomConfigFile(file)) {
      return 'config.yaml';
    }
    return path.relative(effectiveBase, file);
  }

  /**
   * The archive root: the common directory of the flows. A --config file that
   * lives elsewhere (../ci-config.yaml) must not move the root up, or the
   * flows would sit in a sub directory next to the config.
   */
  private zipBaseDirectory(files: string[], baseDir?: string): string {
    if (baseDir) {
      return baseDir;
    }
    const flowFiles = files.filter((f) => !this.isCustomConfigFile(f));
    return this.computeCommonDirectory(flowFiles.length ? flowFiles : files);
  }

  /**
   * Compute the common parent directory of all files
   */
  private computeCommonDirectory(files: string[]): string {
    if (files.length === 0) return process.cwd();
    if (files.length === 1) return path.dirname(files[0]);

    const dirs = files.map((f) => path.dirname(path.resolve(f)));
    const parts = dirs[0].split(path.sep);
    let commonLength = parts.length;

    for (let i = 1; i < dirs.length; i++) {
      const dirParts = dirs[i].split(path.sep);
      commonLength = Math.min(commonLength, dirParts.length);
      for (let j = 0; j < commonLength; j++) {
        if (parts[j] !== dirParts[j]) {
          commonLength = j;
          break;
        }
      }
    }

    return parts.slice(0, commonLength).join(path.sep) || path.sep;
  }

  /**
   * Before submitting a device matrix, spell out what is about to run: every
   * flow executes once per device, so the cost is devices × flows.
   */
  private logDeviceMatrixSummary(
    capabilities: {
      deviceName: string;
      version?: string;
      realDevice?: string;
    }[],
  ): void {
    if (this.options.quiet || capabilities.length < 2) return;
    const flows = this.uploadedFlowCount;
    const total =
      flows != null ? ` = ${flows * capabilities.length} flow runs` : '';
    logger.info(
      `Device matrix: ${capabilities.length} devices${flows != null ? ` × ${flows} flows` : ''}${total}`,
    );
    for (const cap of capabilities) {
      const details = [
        cap.version ? `OS ${cap.version}` : null,
        cap.realDevice === 'true' ? 'real device' : null,
      ]
        .filter(Boolean)
        .join(', ');
      logger.info(`  • ${cap.deviceName}${details ? ` (${details})` : ''}`);
    }
  }

  private async runTests() {
    try {
      const capabilities = this.options.getCapabilitiesList(
        this.detectedPlatform,
      );
      const maestroOptions = this.options.getMaestroOptions();
      const metadata = this.options.metadata;
      this.logDeviceMatrixSummary(capabilities);
      const response = await this.startRunsOnce(
        'Starting the Maestro run',
        capabilities.length,
        (idempotency) =>
          axios.post(
            `${this.URL}/${this.appId}/run`,
            {
              capabilities,
              ...(maestroOptions && { maestroOptions }),
              ...(this.options.shardSplit && {
                shardSplit: this.options.shardSplit,
              }),
              ...(this.options.maxFailures && {
                failFast: this.options.maxFailures,
              }),
              ...(metadata && { metadata }),
              ...(this.options.priority && { priority: this.options.priority }),
              ...(this.options.cancelPrevious && { cancelPrevious: true }),
              ...(this.otherAppUrls.length > 0 && {
                otherApps: this.otherAppUrls,
              }),
            },
            {
              headers: {
                'Content-Type': 'application/json',
                'User-Agent': utils.getUserAgent(),
                ...idempotency,
              },
              auth: {
                username: this.credentials.userName,
                password: this.credentials.accessKey,
              },
              timeout: HTTP.TIMEOUT_MS,
            },
          ),
        async () => (await this.getStatus()).runs?.length ?? 0,
      );
      // The answer was lost, but the runs exist: follow them.
      if (!response) return true;

      // Check for version update notification
      const latestVersion = response.headers?.['x-testingbotctl-version'];
      utils.checkForUpdate(latestVersion);

      const result = response.data;

      // Capture real-time update server info
      if (result.update_server && result.update_key) {
        this.updateServer = result.update_server;
        this.updateKey = result.update_key;
      }

      if (result.cancelled_previous) {
        this.logCancelledPrevious(result.cancelled_previous);
      }

      // The server registers a GitHub check when the run carries repo + commit
      // metadata and the TestingBot GitHub App is installed for that repo.
      if (result.ci_check?.repo && !this.options.quiet) {
        logger.info(
          `GitHub check registered for ${result.ci_check.repo}@${String(result.ci_check.commit_sha).slice(0, 7)}; the PR status updates when the run completes.`,
        );
      }

      if (result.success === false) {
        // API returns errors as an array
        const errorMessage =
          result.errors?.join('\n') || result.error || 'Unknown error';
        throw new TestingBotError(`Running Maestro test failed`, {
          cause: errorMessage,
        });
      }

      return true;
    } catch (error) {
      if (error instanceof TestingBotError) {
        throw error;
      }
      throw await this.handleErrorWithDiagnostics(
        error,
        'Running Maestro test failed',
      );
    }
  }

  private async getStatus(): Promise<MaestroStatusResponse> {
    try {
      return await this.withRetry('Getting Maestro test status', async () => {
        const response = await axios.get(`${this.URL}/${this.appId}`, {
          headers: {
            'User-Agent': utils.getUserAgent(),
          },
          auth: {
            username: this.credentials.userName,
            password: this.credentials.accessKey,
          },
          timeout: HTTP.TIMEOUT_MS,
        });

        // Check for version update notification
        const latestVersion = response.headers?.['x-testingbotctl-version'];
        utils.checkForUpdate(latestVersion);

        if (this.options.debug) {
          // The API returns -e values in `options.env` in plain text.
          logger.debug(
            `API response: ${JSON.stringify(maskEnv(response.data), null, 2)}`,
          );
        }

        return this.scopeRuns(response.data, this.runScope);
      });
    } catch (error) {
      throw await this.handleErrorWithDiagnostics(
        error,
        'Failed to get Maestro test status',
      );
    }
  }

  private async waitForCompletion(): Promise<MaestroResult> {
    let status: MaestroStatusResponse;

    if (this.options.retry > 0) {
      // Retry failed flows the moment they settle — while the rest of the run
      // is still executing — instead of waiting for the whole run to finish
      // first. Each retry creates a new attempt that surfaces in the live
      // table (marked with the ↻ icon) on the following poll.
      const retriedFrom = new Set<number>();
      const abandoned = new Set<number>();
      status = await this.pollOnce(
        (s) => this.retriesComplete(s, retriedFrom, abandoned),
        (s) => this.issueEligibleRetries(s, retriedFrom, abandoned),
      );
    } else {
      status = await this.pollOnce((s) => s.completed);
    }

    return this.finalize(status);
  }

  /**
   * Poll completion condition used when --retry > 0. True once no flow is
   * still running and no failed flow is still eligible for — or awaiting the
   * result of — a retry. Replaces the run-level `completed` flag, which can
   * flip prematurely while a freshly-queued retry has not yet surfaced.
   */
  private retriesComplete(
    status: MaestroStatusResponse,
    retriedFrom: Set<number>,
    abandoned: Set<number>,
  ): boolean {
    for (const run of status.runs) {
      const flows = run.flows ?? [];
      if (flows.length === 0) {
        // No flows yet: only settled once the run itself reaches a terminal
        // state (e.g. it failed before producing any flow, or it was cancelled).
        if (!TERMINAL_RUN_STATUSES.has(run.status)) return false;
        continue;
      }

      const attempts = this.computeFlowAttempts(flows);
      for (const latest of this.groupLatest(flows)) {
        if (latest.status === 'WAITING' || latest.status === 'READY') {
          return false; // still running
        }
        if (this.isFlowFailed(latest) && !abandoned.has(latest.id)) {
          // A retry was issued from this attempt but its replacement has not
          // surfaced yet — wait for the new attempt to appear and settle.
          if (retriedFrom.has(latest.id)) return false;
          // Still within the retry budget: a retry is about to be issued.
          const attemptNumber = attempts.get(latest.id) ?? 1;
          if (attemptNumber <= this.options.retry) return false;
        }
      }
    }
    return true;
  }

  /**
   * Issues a retry for every failed flow/shard whose latest attempt has just
   * settled and still has retries left — immediately, without waiting for the
   * rest of the run. Each attempt id is retried at most once; a retry whose
   * request permanently fails is abandoned so the poll loop can still finish.
   */
  private async issueEligibleRetries(
    status: MaestroStatusResponse,
    retriedFrom: Set<number>,
    abandoned: Set<number>,
  ): Promise<void> {
    if (this.isShuttingDown || this.failFastStopped) return;

    for (const run of status.runs) {
      const flows = run.flows ?? [];
      if (flows.length === 0) continue;

      const attempts = this.computeFlowAttempts(flows);
      for (const latest of this.groupLatest(flows)) {
        if (!this.isFlowFailed(latest)) continue;
        if (retriedFrom.has(latest.id) || abandoned.has(latest.id)) continue;

        const attemptNumber = attempts.get(latest.id) ?? 1;
        if (attemptNumber > this.options.retry) continue; // budget exhausted

        try {
          await this.retryFlow(run.id, latest.id);
          retriedFrom.add(latest.id);
          setTitle(`maestro · retry ${attemptNumber}/${this.options.retry}`);
        } catch (err) {
          // Couldn't queue the retry — give up on this attempt so completion
          // isn't blocked forever waiting for a replacement that never comes.
          abandoned.add(latest.id);
          logger.warn(
            `Could not retry flow "${latest.name}" (run ${run.id}): ${
              err instanceof Error ? err.message : err
            }`,
          );
        }
      }
    }
  }

  /**
   * Triggers a retry of a single flow/shard and returns the new attempt's
   * MaestroRunTest id.
   */
  private async retryFlow(
    runId: number,
    flowId: number,
  ): Promise<number | undefined> {
    return await this.withRetry('Retrying Maestro flow', async () => {
      const response = await axios.post(
        `${this.URL}/${this.appId}/${runId}/${flowId}/retry`,
        {},
        {
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': utils.getUserAgent(),
          },
          auth: {
            username: this.credentials.userName,
            password: this.credentials.accessKey,
          },
          timeout: HTTP.TIMEOUT_MS,
        },
      );

      const data = response.data;
      if (data?.success === false) {
        const errorMessage =
          data.errors?.join('\n') || data.error || 'Unknown error';
        throw new TestingBotError('Retrying Maestro flow failed', {
          cause: errorMessage,
        });
      }

      return data?.flow?.id as number | undefined;
    });
  }

  /**
   * Stops a run, overriding the base provider's `/stop` with Maestro's `/cancel`.
   *
   * A 409 means the run reached a terminal state first, which is the normal
   * outcome when Ctrl-C lands as the last flow finishes. That is a success for
   * our purposes, so it is not reported as a failure to stop.
   */
  protected override async stopRun(runId: number): Promise<void> {
    if (!this.appId) {
      return;
    }

    try {
      await axios.post(
        `${this.URL}/${this.appId}/${runId}/cancel`,
        {},
        {
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': utils.getUserAgent(),
          },
          auth: {
            username: this.credentials.userName,
            password: this.credentials.accessKey,
          },
          timeout: HTTP.TIMEOUT_MS,
        },
      );

      if (!this.options.quiet) {
        logger.info(`Cancelled run ${runId}`);
      }
    } catch (error) {
      if (axios.isAxiosError(error) && error.response?.status === 409) {
        return;
      }
    }
  }

  /** Stable key identifying the logical flow/shard a flow attempt belongs to. */
  private flowGroupKey(flow: MaestroFlowInfo): string {
    const run = this.flowRuns.get(flow.id);
    const scope = run ? `run:${run.id}:` : '';
    return flow.shard_index != null
      ? `${scope}shard:${flow.shard_index}`
      : `${scope}name:${flow.name}`;
  }

  /** Latest attempt per logical flow/shard (highest id wins). */
  private groupLatest(flows: MaestroFlowInfo[]): MaestroFlowInfo[] {
    const latest = new Map<string, MaestroFlowInfo>();
    for (const flow of flows) {
      const key = this.flowGroupKey(flow);
      const current = latest.get(key);
      if (!current || flow.id > current.id) latest.set(key, flow);
    }
    return [...latest.values()];
  }

  /**
   * Maps each flow's id to its 1-based attempt number within its logical
   * group (ordered by id). The first attempt is 1; anything higher is a retry.
   */
  private computeFlowAttempts(flows: MaestroFlowInfo[]): Map<number, number> {
    const groups = new Map<string, MaestroFlowInfo[]>();
    for (const flow of flows) {
      const key = this.flowGroupKey(flow);
      const arr = groups.get(key);
      if (arr) arr.push(flow);
      else groups.set(key, [flow]);
    }

    const attempts = new Map<number, number>();
    for (const arr of groups.values()) {
      arr
        .slice()
        .sort((a, b) => a.id - b.id)
        .forEach((flow, index) => attempts.set(flow.id, index + 1));
    }
    return attempts;
  }

  /**
   * The flow name as shown in the table, prefixed with a retry marker when the
   * row is a retry attempt. Reads the attempt map populated at render time.
   */
  private flowRowName(flow: MaestroFlowInfo): string {
    const attempt = this.flowAttempts.get(flow.id) ?? 1;
    const run = this.flowRuns.get(flow.id);
    const name =
      this.flowTableHasSeveralRuns && run
        ? `${flow.name} · ${this.getRunDisplayName(run)}`
        : flow.name;
    if (attempt > 1) {
      return `${RETRY_ICON} ${name} (retry ${attempt - 1})`;
    }
    return name;
  }

  /**
   * Colorizes the retry marker without affecting column width: the padding is
   * computed on the plain string first, then the glyph is wrapped in color.
   */
  private colorizeRetryIcon(text: string): string {
    return text.includes(RETRY_ICON)
      ? text.replace(RETRY_ICON, pc.cyan(RETRY_ICON))
      : text;
  }

  /**
   * Decided by status and success only. error_messages also carries stderr
   * noise from flows that passed (e.g. Maestro's log4j complaining at
   * shutdown), so its presence alone does not mean the flow failed.
   */
  private isFlowFailed(flow: MaestroFlowInfo): boolean {
    return (
      (flow.status === 'DONE' && flow.success !== 1) ||
      flow.status === 'FAILED' ||
      flow.status === 'CANCELLED'
    );
  }

  /**
   * --fail-fast: the first failure that will not be retried — a flow whose
   * latest attempt failed with the --retry budget used up, or a run that
   * ended without passing and without flows. Undefined while there is none.
   */
  private firstFinalFailure(status: MaestroStatusResponse): string | undefined {
    for (const run of status.runs) {
      const flows = run.flows ?? [];
      if (flows.length === 0) {
        if (TERMINAL_RUN_STATUSES.has(run.status) && !this.runPassed(run)) {
          return `Run ${run.id} (${this.getRunDisplayName(run)})`;
        }
        continue;
      }
      const attempts = this.computeFlowAttempts(flows);
      for (const latest of this.groupLatest(flows)) {
        if (!this.isFlowFailed(latest)) continue;
        if ((attempts.get(latest.id) ?? 1) > this.options.retry) {
          return `Flow "${latest.name}" on ${this.getRunDisplayName(run)}`;
        }
      }
    }
    return undefined;
  }

  /** Failed flows/shards, considering only the latest attempt per group. */
  private failedLatestAttempts(
    runs: MaestroRunInfo[],
  ): Array<{ runId: number; flow: MaestroFlowInfo }> {
    const failed: Array<{ runId: number; flow: MaestroFlowInfo }> = [];
    for (const run of runs) {
      for (const flow of this.groupLatest(run.flows ?? [])) {
        if (this.isFlowFailed(flow)) failed.push({ runId: run.id, flow });
      }
    }
    return failed;
  }

  /** A run passes if every logical flow's latest attempt passed. */
  private runPassed(run: MaestroRunInfo): boolean {
    // A flow can finish with success 1 after its run was cancelled.
    if (run.status === 'CANCELLED') return false;
    const groups = this.groupLatest(run.flows ?? []);
    if (groups.length === 0) return run.success === 1;
    return groups.every((flow) => !this.isFlowFailed(flow));
  }

  private computeOverallSuccess(runs: MaestroRunInfo[]): boolean {
    return runs.every((run) => this.runPassed(run));
  }

  protected override followCommand(): string | undefined {
    return this.appId
      ? `testingbot status --id ${this.appId} --wait`
      : undefined;
  }

  /**
   * Adds per-flow rows to the JSON run. Every attempt is listed so retries
   * are visible; `latest` marks the attempt whose verdict counts, and the run's
   * `passed` follows the same last-attempt-wins rule as the console summary.
   */
  protected override runToJson(run: MaestroRunInfo): JsonRunResult {
    const flows = run.flows ?? [];
    const attempts = this.computeFlowAttempts(flows);
    const latestIds = new Set(this.groupLatest(flows).map((flow) => flow.id));

    const jsonFlows: JsonFlowResult[] = flows
      .slice()
      .sort((a, b) => a.id - b.id)
      .map((flow) => {
        const durationSeconds =
          flow.requested_at && flow.completed_at
            ? Math.max(
                0,
                Math.floor(
                  (new Date(flow.completed_at).getTime() -
                    new Date(flow.requested_at).getTime()) /
                    1000,
                ),
              )
            : undefined;
        return {
          id: flow.id,
          runId: run.id,
          name: flow.name,
          status: flow.status,
          passed: !this.isFlowFailed(flow) && flow.status === 'DONE',
          attempt: attempts.get(flow.id) ?? 1,
          latest: latestIds.has(flow.id),
          ...(flow.shard_index != null && { shardIndex: flow.shard_index }),
          ...(flow.requested_at && { startedAt: flow.requested_at }),
          ...(flow.completed_at && { completedAt: flow.completed_at }),
          ...(durationSeconds != null && { durationSeconds }),
          errors: flow.error_messages ?? [],
        };
      });

    const base = super.runToJson(run);
    return {
      ...base,
      // Prefer the device that actually ran over the requested capability:
      // a wildcard or partial name like "*" is meaningless in a report.
      device: {
        name: run.environment?.device || base.device.name,
        platform: base.device.platform,
        ...((run.environment?.version || base.device.version) && {
          version: run.environment?.version || base.device.version,
        }),
      },
      passed: this.runPassed(run),
      flows: jsonFlows,
    };
  }

  /**
   * Polls the run status, rendering the live flow table, until `isComplete`
   * returns true. Returns the raw status without printing the final summary or
   * fetching reports/artifacts — that is finalize()'s job.
   *
   * `onPoll`, when provided, runs after each poll is rendered and before the
   * completion check — used by --retry to queue retries for flows that have
   * just failed without waiting for the rest of the run to finish.
   */
  private async pollOnce(
    isComplete: (status: MaestroStatusResponse) => boolean,
    onPoll?: (status: MaestroStatusResponse) => Promise<void>,
  ): Promise<MaestroStatusResponse> {
    this.startWaitClock();
    const startTime = Date.now();
    const previousStatus: Map<number, MaestroRunInfo['status']> = new Map();
    const previousFlowStatus: Map<number, MaestroFlowStatus> = new Map();
    const urlDisplayed: Set<number> = new Set();
    let flowsTableDisplayed = false;
    let displayedLineCount = 0;
    let pollInterval = this.MIN_POLL_INTERVAL_MS;
    let previousSignature: string | null = null;

    while (true) {
      // Check if we're shutting down
      if (this.isShuttingDown) {
        throw new TestingBotError('Test run cancelled by user');
      }

      const status = await this.getStatus();

      // Track active run IDs for graceful shutdown. CANCELLED belongs in the terminal
      // set: a run cancelled from the dashboard while we poll must not be listed as
      // active, or Ctrl-C would fire another stop at a run that is already settled.
      this.activeRunIds = status.runs
        .filter((run) => !TERMINAL_RUN_STATUSES.has(run.status))
        .map((run) => run.id);

      const counted = this.currentRuns(status.runs).flatMap((run) =>
        this.groupLatest(run.flows ?? []),
      );
      this.showProgress(
        counted.filter((f) => f.status !== 'WAITING' && f.status !== 'READY')
          .length,
        counted.length,
        counted.filter((f) => this.isFlowFailed(f)).length,
      );

      const running = status.runs.find((r) => r.status === 'READY');
      if (running) {
        const device =
          running.environment?.name || running.capabilities.deviceName;
        setTitle(`maestro · running · ${device}`);
      }

      // Log current status of runs (unless quiet mode)
      if (!this.options.quiet) {
        // Check if any run has flows and display them
        const allFlows: MaestroFlowInfo[] = [];
        for (const run of status.runs) {
          if (run.flows && run.flows.length > 0) {
            allFlows.push(...run.flows);
            for (const flow of run.flows) this.flowRuns.set(flow.id, run);
          }
        }
        this.flowTableHasSeveralRuns =
          status.runs.filter((r) => (r.flows?.length ?? 0) > 0).length > 1;

        // Show realtime URL once per run (before any in-place updates)
        for (const run of status.runs) {
          if (!urlDisplayed.has(run.id)) {
            console.log(
              `  🔗 Run ${run.id} (${this.getRunDisplayName(run)}): Watch in realtime:`,
            );
            console.log(`     ${linkUrl(this.dashboardUrl(run.id) as string)}`);
            urlDisplayed.add(run.id);
          }
        }
        if (urlDisplayed.size > 0) this.printKeyHint();

        if (allFlows.length > 0 && !utils.isInteractive()) {
          // CI logs and pipes: append-only, no cursor movement or spinner
          // frames, every flow listed (no terminal height to fit).
          this.spinner.stop();
          this.appendFinishedFlows(allFlows, previousFlowStatus);
        } else if (allFlows.length > 0) {
          // Check if any flow has failed (for showing error column)
          const hasFailures = this.hasAnyFlowFailed(allFlows);

          if (!flowsTableDisplayed) {
            // Flows have arrived — stop the run-level spinner so it doesn't
            // fight the flow table's cursor-based in-place updates.
            this.spinner.stop();
            // First time showing flows - display header and initial state
            console.log(); // Empty line before flows table
            this.displayFlowsTableHeader(hasFailures);
            displayedLineCount = this.displayFlowsWithLimit(
              allFlows,
              previousFlowStatus,
              hasFailures,
            );
            flowsTableDisplayed = true;
            this.latestFlows = allFlows;
            this.latestDisplayedLineCount = displayedLineCount;
            this.startFlowAnimation(previousFlowStatus);
          } else {
            // Update flows in place
            displayedLineCount = this.updateFlowsInPlace(
              allFlows,
              previousFlowStatus,
              displayedLineCount,
            );
            this.latestFlows = allFlows;
            this.latestDisplayedLineCount = displayedLineCount;
          }
        } else {
          // No flows yet, show run status
          this.displayRunStatus(status.runs, startTime, previousStatus);
        }
      }

      // Queue any eligible retries from this poll's results before deciding
      // whether we're done, so a flow that just failed is retried immediately
      // rather than after the whole run completes.
      if (onPoll) {
        await onPoll(status);
      }

      if (this.options.failFast && !this.failFastStopped) {
        const failure = this.firstFinalFailure(status);
        if (failure) {
          this.stopFlowAnimation();
          await this.stopAfterFailure(failure);
        }
      }

      // After --fail-fast the cancelled flows look failed but are never
      // retried, so the run states alone decide when we are done.
      const done = this.failFastStopped
        ? status.runs.every((run) => TERMINAL_RUN_STATUSES.has(run.status))
        : isComplete(status);
      if (done) {
        this.stopFlowAnimation();
        this.flowsTableDisplayed = flowsTableDisplayed;
        this.latestDisplayedLineCount = displayedLineCount;
        return status;
      }

      // Checked after getStatus() so a run that completes during the final
      // sleep is returned as success on the next iteration instead of being
      // misreported as a timeout.
      if (this.waitTimedOut()) {
        // `status --wait` only watches a project it did not start: give up
        // waiting, but leave the runs alone.
        if (this.watchOnly) {
          throw new TestingBotError(
            `Stopped waiting after ${Math.round(this.waitLimitMs / 60000)} minutes; project ${this.appId} is still running`,
          );
        }
        this.timeoutError = await this.stopTimedOutRuns();
        this.flowsTableDisplayed = flowsTableDisplayed;
        this.latestDisplayedLineCount = displayedLineCount;
        return status;
      }

      const signature = JSON.stringify(
        status.runs.map((r) => [
          r.id,
          r.status,
          r.success,
          r.flows?.map((f) => [f.id, f.status]) ?? [],
        ]),
      );
      const changed = signature !== previousSignature;
      previousSignature = signature;
      pollInterval = this.computeNextPollInterval(pollInterval, changed);
      await this.sleep(pollInterval);
    }
  }

  /**
   * Renders the final table/summary, reports the last-attempt-wins result, and
   * fetches reports/artifacts. Called once after the (optional) retry loop.
   */
  private async finalize(
    status: MaestroStatusResponse,
  ): Promise<MaestroResult> {
    this.stopFlowAnimation();

    // Display final flows table with error messages if there are failures
    if (!this.options.quiet && this.flowsTableDisplayed) {
      const allFlows: MaestroFlowInfo[] = [];
      for (const run of status.runs) {
        if (run.flows && run.flows.length > 0) {
          allFlows.push(...run.flows);
          for (const flow of run.flows) this.flowRuns.set(flow.id, run);
        }
      }
      this.flowTableHasSeveralRuns =
        status.runs.filter((r) => (r.flows?.length ?? 0) > 0).length > 1;

      this.flowAttempts = this.computeFlowAttempts(allFlows);
      const hasFailures = this.hasAnyFlowFailed(allFlows);
      if (hasFailures) {
        // Move cursor up to overwrite the existing table
        // +2 for header and separator lines
        const linesToMove = this.latestDisplayedLineCount + 2;
        process.stdout.write(`\x1b[${linesToMove}A`);

        // Clear header line, write new header, then clear separator line
        const { header, separator } = this.buildFlowsTableHeader(true);
        process.stdout.write('\x1b[2K');
        console.log(header);
        process.stdout.write('\x1b[2K');
        console.log(separator);
        this.flowTableHasFailuresColumn = true;

        // Redraw all flows with error messages
        for (const flow of allFlows) {
          // Clear the line before writing
          process.stdout.write('\x1b[2K');
          this.displayFlowRow(flow, false, true);
        }
      }
    }

    // The verdict itself is the CLI's summary card (last-attempt-wins per
    // run); --quiet, which has no card, still gets a one-line failure count.
    this.spinner.stop();
    const allSucceeded = this.computeOverallSuccess(status.runs);

    if (allSucceeded) {
      setTitle('maestro · ✔ passed');
    } else {
      const failedRuns = status.runs.filter((run) => !this.runPassed(run));
      const failedFlows = this.failedLatestAttempts(status.runs);
      if (failedFlows.length > 0) {
        setTitle(`maestro · ✘ ${failedFlows.length} failed`);
        if (this.options.quiet) {
          logger.error(
            `${failedFlows.length} flow(s) failed across ${failedRuns.length} run(s)`,
          );
        }
      } else {
        setTitle(`maestro · ✘ ${failedRuns.length} failed`);
        if (this.options.quiet) {
          logger.error(`${failedRuns.length} test run(s) failed`);
        }
      }
    }

    if (this.timeoutError) {
      // The stopped runs have no final report or artifacts to wait for.
      setTitle('maestro · ✘ timed out');
      return {
        success: false,
        outcome: 'failed',
        error: this.timeoutError,
        runs: status.runs,
      };
    }

    if (this.options.report && this.options.reportOutputDir) {
      await this.fetchReports(status.runs);
    }

    if (this.options.downloadArtifacts) {
      await this.downloadArtifacts(status.runs);
    }

    return {
      success: allSucceeded,
      outcome: allSucceeded ? 'passed' : 'failed',
      ...(this.failFastStopped && { error: this.failFastError }),
      runs: status.runs,
    };
  }

  /**
   * `testingbot status`: reports the current state of an existing project.
   * With `wait`, blocks until every run has finished and prints the same live
   * table and summary as a foreground `maestro` run.
   */
  public async status(
    appId: number,
    options: { wait?: boolean } = {},
  ): Promise<MaestroResult> {
    this.appId = appId;
    try {
      if (options.wait) {
        // Deliberately no signal handlers: the foreground `maestro` command
        // cancels its runs on Ctrl-C, but `status --wait` only watches a
        // project it did not start. Interrupting the watcher must not stop
        // the tests.
        if (!this.options.quiet) {
          logger.info(
            `Waiting for project ${appId} to complete (Ctrl-C detaches; the runs keep going)...`,
          );
        }
        this.watchOnly = true;
        return await this.waitForCompletion();
      }

      const status = await this.getStatus();
      if (!this.options.quiet) {
        this.printStatusSummary(status);
      }
      const outcome = !status.completed
        ? 'running'
        : this.computeOverallSuccess(status.runs)
          ? 'passed'
          : 'failed';
      return { success: outcome === 'passed', outcome, runs: status.runs };
    } catch (error) {
      this.spinner.stop();
      this.stopFlowAnimation();
      return this.errorResult(error);
    }
  }

  /**
   * `testingbot rerun`: re-runs individual flows of an existing project —
   * by default every failed flow, optionally narrowed to some runs (devices)
   * and/or named flows — without re-uploading anything or re-running the
   * flows that passed. Each flow is retried through the per-flow retry
   * endpoint, which reproduces the original attempt (same device, options and
   * shard) as a new attempt inside the same run.
   *
   * Unless `async`, it then waits with the live table. The table, summary,
   * exit code, reports and artifacts cover only the runs that were re-run.
   */
  public async rerun(
    appId: number,
    selection: { runIds?: number[]; flows?: string[] } = {},
  ): Promise<MaestroResult> {
    this.appId = appId;
    try {
      if (this.options.reportOutputDir) {
        await this.ensureOutputDirectory(this.options.reportOutputDir);
      }
      if (this.options.downloadArtifacts && this.options.artifactsOutputDir) {
        await this.ensureOutputDirectory(this.options.artifactsOutputDir);
      }
      const status = await this.getStatus();
      const targets = this.selectRerunTargets(status, selection);

      if (targets.length === 0) {
        if (!this.options.quiet) {
          logger.info(`No failed flows to re-run in project ${appId}.`);
        }
        const runs = this.scopeRuns(status, selection.runIds).runs;
        const passed = this.computeOverallSuccess(runs);
        return { success: passed, outcome: passed ? 'passed' : 'failed', runs };
      }

      const rerunRunIds = new Set<number>();
      const newAttemptIds = new Set<number>();
      const failures: string[] = [];
      for (const { run, flow } of targets) {
        const where = `"${flow.name}" on ${this.getRunDisplayName(run)} (run ${run.id})`;
        try {
          const newId = await this.retryFlow(run.id, flow.id);
          rerunRunIds.add(run.id);
          if (newId != null) newAttemptIds.add(newId);
          if (!this.options.quiet) logger.info(`Re-running ${where}`);
        } catch (err) {
          failures.push(`${where}: ${this.rerunErrorMessage(err)}`);
        }
      }
      for (const failure of failures) {
        logger.warn(`Could not re-run ${failure}`);
      }
      if (rerunRunIds.size === 0) {
        throw new TestingBotError('None of the selected flows could be re-run');
      }

      this.runScope = rerunRunIds;
      if (this.options.async) {
        if (!this.options.quiet) {
          logger.info(
            `Check on it with: testingbot status --id ${appId} --wait`,
          );
        }
        return {
          success: true,
          outcome: 'running',
          runs: (await this.getStatus()).runs,
        };
      }

      // Deliberately no signal handlers, as with `status --wait`: Ctrl-C
      // detaches and leaves the re-run flows running.
      if (!this.options.quiet) {
        logger.info(
          `Waiting for the re-run to complete (Ctrl-C detaches; the flows keep going)...`,
        );
      }
      this.watchOnly = true;
      const finalStatus = await this.pollOnce((s) =>
        this.rerunComplete(s, newAttemptIds),
      );
      return await this.finalize(finalStatus);
    } catch (error) {
      this.spinner.stop();
      this.stopFlowAnimation();
      return this.errorResult(error);
    }
  }

  /**
   * The latest attempt of each flow/shard to re-run. Without `flows`, every
   * failed one; with `flows`, those matching by name (with or without the
   * .yaml/.yml extension) or by attempt id, whatever their outcome. A
   * selection that names something unknown, or a flow that is still running,
   * is an error rather than silently skipped.
   */
  private selectRerunTargets(
    status: MaestroStatusResponse,
    selection: { runIds?: number[]; flows?: string[] },
  ): Array<{ run: MaestroRunInfo; flow: MaestroFlowInfo }> {
    const runs = this.selectedRuns(status, selection.runIds);
    const targets: Array<{ run: MaestroRunInfo; flow: MaestroFlowInfo }> = [];
    if (!selection.flows?.length) {
      for (const run of runs) {
        for (const flow of this.groupLatest(run.flows ?? [])) {
          if (this.isFlowFailed(flow)) targets.push({ run, flow });
        }
      }
    } else {
      for (const target of this.matchNamedFlows(
        runs,
        selection.flows,
        Boolean(selection.runIds?.length),
      )) {
        const { run, flow } = target;
        if (flow.status === 'WAITING' || flow.status === 'READY') {
          throw new TestingBotError(
            `Flow "${flow.name}" on ${this.getRunDisplayName(run)} (run ${run.id}) is still running`,
          );
        }
        targets.push(target);
      }
    }

    // A cancelled run cannot be retried flow by flow; say so up front instead
    // of surfacing one 409 per flow.
    const cancelled = targets.filter((t) => t.run.status === 'CANCELLED');
    for (const runId of new Set(cancelled.map((t) => t.run.id))) {
      logger.warn(
        `Run ${runId} was cancelled and cannot be re-run flow by flow; retry the whole run from the dashboard instead.`,
      );
    }
    return targets.filter((t) => t.run.status !== 'CANCELLED');
  }

  /**
   * The runs a --run selection names (all runs when it names none). A run id
   * that is not part of the project is an error rather than silently skipped.
   */
  private selectedRuns(
    status: MaestroStatusResponse,
    runIds?: number[],
  ): MaestroRunInfo[] {
    const runs = this.scopeRuns(status, runIds).runs;
    if (runIds?.length) {
      const known = new Set(runs.map((r) => r.id));
      const missing = runIds.filter((id) => !known.has(id));
      if (missing.length > 0) {
        throw new TestingBotError(
          `Run ${missing.join(', ')} is not part of project ${this.appId}. Its runs are: ${
            status.runs.map((r) => r.id).join(', ') || 'none'
          }`,
        );
      }
    }
    return runs;
  }

  /**
   * The latest attempt of every flow/shard a --flow selection names, matched
   * by the id of any of its attempts, or by name: the API's display name
   * ("Android Advanced Flow", titled from the file) or, for a shard, any of its
   * flow files. Names compare without case, .yaml/.yml extension, directory,
   * and with -, _ and spaces alike, so `android-advanced-flow`,
   * `android-advanced-flow.yaml` and "Android Advanced Flow" all match. A name
   * that matches nothing is an error.
   */
  private matchNamedFlows(
    runs: MaestroRunInfo[],
    wanted: string[],
    runsNarrowed: boolean,
  ): Array<{ run: MaestroRunInfo; flow: MaestroFlowInfo }> {
    const normalize = (name: string) =>
      name
        .trim()
        .replace(/^.*[\\/]/, '')
        .replace(/\.ya?ml$/i, '')
        .replace(/[-_\s]+/g, ' ')
        .toLowerCase();
    const matched = new Set<string>();
    const targets: Array<{ run: MaestroRunInfo; flow: MaestroFlowInfo }> = [];

    for (const run of runs) {
      const flows = run.flows ?? [];
      for (const flow of this.groupLatest(flows)) {
        const groupIds = new Set(
          flows
            .filter((f) => this.flowGroupKey(f) === this.flowGroupKey(flow))
            .map((f) => String(f.id)),
        );
        const hits = wanted.filter(
          (w) =>
            w === flow.name ||
            normalize(w) === normalize(flow.name) ||
            (flow.flows ?? []).some((f) => normalize(f) === normalize(w)) ||
            groupIds.has(w),
        );
        if (hits.length === 0) continue;
        hits.forEach((h) => matched.add(h));
        targets.push({ run, flow });
      }
    }

    const unknown = wanted.filter((w) => !matched.has(w));
    if (unknown.length > 0) {
      const names = [
        ...new Set(runs.flatMap((r) => (r.flows ?? []).map((f) => f.name))),
      ];
      throw new TestingBotError(
        `No flow named ${unknown.map((u) => `"${u}"`).join(', ')} in ${
          runsNarrowed ? 'the selected runs' : `project ${this.appId}`
        }. Flows: ${names.join(', ') || 'none'}`,
      );
    }
    return targets;
  }

  /** The status narrowed to the given runs (all runs when none are given). */
  private scopeRuns(
    status: MaestroStatusResponse,
    runIds?: Iterable<number>,
  ): MaestroStatusResponse {
    const ids = runIds ? new Set(runIds) : undefined;
    if (!ids || ids.size === 0) return status;
    const runs = status.runs.filter((r) => ids.has(r.id));
    return {
      ...status,
      runs,
      completed: runs.every((r) => TERMINAL_RUN_STATUSES.has(r.status)),
    };
  }

  /**
   * Done once every new attempt has surfaced and settled and the re-run runs
   * are terminal. Checking the new attempts too keeps a poll that lands
   * before the server reopened a run from ending the wait early.
   */
  private rerunComplete(
    status: MaestroStatusResponse,
    newAttemptIds: Set<number>,
  ): boolean {
    if (!status.runs.every((r) => TERMINAL_RUN_STATUSES.has(r.status))) {
      return false;
    }
    const settled = new Map<number, boolean>();
    for (const run of status.runs) {
      for (const flow of run.flows ?? []) {
        settled.set(
          flow.id,
          flow.status !== 'WAITING' && flow.status !== 'READY',
        );
      }
    }
    return [...newAttemptIds].every((id) => settled.get(id) === true);
  }

  /** The API's own refusal text (e.g. the 409 for a removed flow) when present. */
  private rerunErrorMessage(err: unknown): string {
    if (axios.isAxiosError(err)) {
      const data = err.response?.data as
        | { error?: string; errors?: string[] }
        | undefined;
      const text = data?.error || data?.errors?.join('; ');
      if (text) return text;
    }
    if (err instanceof TestingBotError && err.cause) return String(err.cause);
    return err instanceof Error ? err.message : String(err);
  }

  /**
   * `testingbot artifacts`: downloads reports and/or artifact bundles for a
   * finished project, reusing the same code path as `--report` and
   * `--download-artifacts` on a foreground run.
   */
  public async artifacts(
    appId: number,
    selection: { runIds?: number[]; flows?: string[] } = {},
  ): Promise<MaestroResult> {
    this.appId = appId;
    try {
      if (!this.options.report && !this.options.downloadArtifacts) {
        throw new TestingBotError(
          'Nothing to download: pass --report <format> and/or --download-artifacts.',
        );
      }
      if (this.options.report && !this.options.reportOutputDir) {
        throw new TestingBotError(
          '--report-output-dir is required when --report is specified',
        );
      }
      if (this.options.reportOutputDir) {
        await this.ensureOutputDirectory(this.options.reportOutputDir);
      }
      if (this.options.downloadArtifacts && this.options.artifactsOutputDir) {
        await this.ensureOutputDirectory(this.options.artifactsOutputDir);
      }

      const status = await this.getStatus();
      if (!status.completed) {
        throw new TestingBotError(
          `Project ${appId} is still running. Wait for it with "testingbot status --id ${appId} --wait" and try again.`,
        );
      }

      const runs = this.selectedRuns(status, selection.runIds);
      let artifactRuns = runs;
      if (selection.flows?.length) {
        const targets = this.matchNamedFlows(
          runs,
          selection.flows,
          Boolean(selection.runIds?.length),
        );
        // Every attempt of a named flow, so a retried flow keeps the failing
        // attempt next to the one that passed.
        const ids = new Set<number>();
        for (const { run, flow } of targets) {
          const key = this.flowGroupKey(flow);
          for (const f of run.flows ?? []) {
            if (this.flowGroupKey(f) === key) ids.add(f.id);
          }
        }
        this.artifactFlowIds = ids;
        const targetRuns = new Set(targets.map((t) => t.run.id));
        artifactRuns = runs.filter((r) => targetRuns.has(r.id));
      }

      await this.fetchReports(runs);
      await this.downloadArtifacts(artifactRuns);

      const allSucceeded = this.computeOverallSuccess(runs);
      return {
        success: allSucceeded,
        outcome: allSucceeded ? 'passed' : 'failed',
        runs: status.runs,
      };
    } catch (error) {
      this.spinner.stop();
      return this.errorResult(error);
    }
  }

  /** `testingbot list`: newest-first page of the account's Maestro projects. */
  public async listProjects(
    params: ListProjectsParams = {},
  ): Promise<MaestroProjectListResponse> {
    try {
      return await this.withRetry('Listing Maestro projects', async () => {
        const response = await axios.get<MaestroProjectListResponse>(this.URL, {
          params: {
            ...(params.count != null && { count: params.count }),
            ...(params.offset != null && { offset: params.offset }),
          },
          headers: { 'User-Agent': utils.getUserAgent() },
          auth: {
            username: this.credentials.userName,
            password: this.credentials.accessKey,
          },
        });
        if (this.options.debug) {
          logger.debug(
            `Project list: ${JSON.stringify(maskEnv(response.data))}`,
          );
        }
        return response.data;
      });
    } catch (error) {
      throw await this.handleErrorWithDiagnostics(
        error,
        'Failed to list Maestro projects',
      );
    }
  }

  /** Logs the error the way run() does and returns an `error` result. */
  private errorResult(error: unknown): MaestroResult {
    logger.error(error instanceof Error ? error.message : String(error));
    if (error instanceof Error && error.cause) {
      const causeMessage = this.extractErrorMessage(error.cause);
      if (causeMessage) {
        logger.error(`  Reason: ${causeMessage}`);
      }
    }
    return {
      success: false,
      outcome: 'error',
      error: error instanceof Error ? error.message : String(error),
      runs: [],
    };
  }

  /** One-shot, non-animated snapshot of a project for `testingbot status`. */
  private printStatusSummary(status: MaestroStatusResponse): void {
    const url = this.dashboardUrl();
    console.log(
      `  Project ${this.appId}: ${status.completed ? 'completed' : pc.cyan('running')}${url ? `  ${pc.dim(linkUrl(url))}` : ''}`,
    );
    for (const run of status.runs) {
      const info = this.getStatusInfo(run.status);
      const verdict =
        run.status === 'DONE' || run.status === 'FAILED'
          ? this.runPassed(run)
            ? pc.green('passed')
            : pc.red('failed')
          : info.text;
      console.log(
        `  ${info.symbol} Run ${run.id} ${pc.dim(`(${this.getRunDisplayName(run)})`)}: ${verdict}`,
      );
      const flows = run.flows ?? [];
      this.flowAttempts = this.computeFlowAttempts(flows);
      for (const flow of flows.slice().sort((a, b) => a.id - b.id)) {
        const display = this.getFlowStatusDisplay(flow);
        const errors =
          this.isFlowFailed(flow) &&
          flow.error_messages &&
          flow.error_messages.length > 0
            ? pc.red(`  ${flow.error_messages[0]}`)
            : '';
        console.log(
          `      ${display.colored}  ${this.colorizeRetryIcon(this.flowRowName(flow))}${errors}`,
        );
      }
    }
  }

  private displayRunStatus(
    runs: MaestroRunInfo[],
    startTime: number,
    previousStatus: Map<number, MaestroRunInfo['status']>,
  ): void {
    const elapsedSeconds = Math.floor((Date.now() - startTime) / 1000);
    const elapsedStr = this.formatElapsedTime(elapsedSeconds);

    const activeMessages: string[] = [];

    for (const run of runs) {
      const prevStatus = previousStatus.get(run.id);
      const statusChanged = prevStatus !== run.status;
      previousStatus.set(run.id, run.status);

      const statusInfo = this.getStatusInfo(run.status);

      if (run.status === 'WAITING' || run.status === 'READY') {
        const label =
          run.status === 'WAITING'
            ? pc.yellow(statusInfo.text)
            : pc.cyan(statusInfo.text);
        activeMessages.push(
          `${label} ${pc.dim(`• Run ${run.id} (${this.getRunDisplayName(run)}) • ${elapsedStr}`)}`,
        );
      } else if (statusChanged) {
        this.spinner.clearLine();
        console.log(
          `  ${statusInfo.symbol} Run ${run.id} ${pc.dim(`(${this.getRunDisplayName(run)})`)}: ${statusInfo.text}`,
        );
      }
    }

    if (activeMessages.length > 0) {
      this.spinner.setMessage(activeMessages.join(pc.dim(' ┊ ')));
    } else {
      this.spinner.stop();
    }
  }

  /**
   * Get the display name for a run, preferring environment.name over capabilities.deviceName
   * This shows the actual device used when a wildcard (*) was specified
   */
  private getRunDisplayName(run: MaestroRunInfo): string {
    return run.environment?.name || run.capabilities.deviceName;
  }

  private getStatusInfo(status: MaestroRunInfo['status']): {
    symbol: string;
    text: string;
  } {
    switch (status) {
      case 'WAITING':
        return { symbol: pc.yellow('◐'), text: 'Waiting for test to start' };
      case 'READY':
        return { symbol: pc.cyan('◑'), text: 'Running test' };
      case 'DONE':
        return { symbol: pc.green('✔'), text: 'Test has finished running' };
      case 'FAILED':
        return { symbol: pc.red('✘'), text: 'Test failed' };
      case 'CANCELLED':
        return { symbol: pc.yellow('⊘'), text: 'Test was cancelled' };
      default:
        return { symbol: pc.dim('?'), text: status };
    }
  }

  private getFlowStatusDisplay(flow: MaestroFlowInfo): {
    text: string;
    colored: string;
  } {
    const frame = FLOW_SPINNER_FRAMES[this.flowAnimationFrame];
    switch (flow.status) {
      case 'WAITING':
        return {
          text: `${frame} WAITING`,
          colored: pc.yellow(`${frame} WAITING`),
        };
      case 'READY':
        return {
          text: `${frame} RUNNING`,
          colored: pc.cyan(`${frame} RUNNING`),
        };
      case 'DONE':
        if (flow.success === 1) {
          return { text: '✔ PASSED', colored: pc.green('✔ PASSED') };
        } else {
          return { text: '✘ FAILED', colored: pc.red('✘ FAILED') };
        }
      case 'FAILED':
        return { text: '✘ FAILED', colored: pc.red('✘ FAILED') };
      case 'CANCELLED':
        return { text: '⊘ CANCELLED', colored: pc.yellow('⊘ CANCELLED') };
      default:
        return { text: flow.status, colored: flow.status };
    }
  }

  private hasAnyFlowFailed(flows: MaestroFlowInfo[]): boolean {
    return flows.some((flow) => this.isFlowFailed(flow));
  }

  private calculateFlowDuration(flow: MaestroFlowInfo): string {
    if (!flow.requested_at) {
      return '-';
    }

    const startTime = new Date(flow.requested_at).getTime();
    let endTime: number;

    if (flow.completed_at) {
      endTime = new Date(flow.completed_at).getTime();
    } else {
      endTime = Date.now();
    }

    const durationSeconds = Math.floor((endTime - startTime) / 1000);
    return this.formatElapsedTime(durationSeconds);
  }

  private getTerminalHeight(): number {
    // Default to 24 if terminal height is not available
    return process.stdout.rows || 24;
  }

  private getMaxDisplayableFlows(): number {
    const terminalHeight = this.getTerminalHeight();
    // Reserve lines for: header (2) + summary line (1) + some padding (3)
    const reservedLines = 6;
    return Math.max(5, terminalHeight - reservedLines);
  }

  private getTerminalWidth(): number {
    return process.stdout.columns || 200;
  }

  /**
   * Returns the maximum length of `flow.name` that keeps the rendered row
   * within the current terminal width, so the row does not visually wrap.
   * Wrapped rows break the `\x1b[NA` cursor-up math used by in-place updates,
   * which is what causes the table to repeat instead of refresh in place
   * (e.g. with --shard-split where the API returns long comma-joined names).
   *
   * Row layout is: " {duration:10} {status:10} {name}[ {error}]" — overhead
   * is 23 plain-width chars before `name`. `extra` reserves room for trailing
   * content like a fail-reason suffix.
   */
  private getMaxNameLength(extra: number = 0): number {
    const overhead = 23 + extra + 1;
    return Math.max(10, this.getTerminalWidth() - overhead);
  }

  private truncateForRow(name: string, max: number): string {
    if (name.length <= max) return name;
    if (max <= 1) return name.slice(0, max);
    return name.slice(0, max - 1) + '…';
  }

  /** Width of the "Fail reason" column: whatever the 53-column table leaves. */
  private getFailReasonWidth(): number {
    return Math.max(10, this.getTerminalWidth() - 54 - 1);
  }

  private singleLine(text: string): string {
    return text.replace(/\s+/g, ' ').trim();
  }

  private getRemainingSummary(
    flows: MaestroFlowInfo[],
    displayedCount: number,
  ): string {
    const remaining = flows.slice(displayedCount);
    if (remaining.length === 0) {
      return '';
    }

    // Count statuses for remaining flows
    let waiting = 0;
    let running = 0;
    let passed = 0;
    let failed = 0;
    let cancelled = 0;

    for (const flow of remaining) {
      switch (flow.status) {
        case 'WAITING':
          waiting++;
          break;
        case 'READY':
          running++;
          break;
        case 'DONE':
          if (flow.success === 1) {
            passed++;
          } else {
            failed++;
          }
          break;
        case 'FAILED':
          failed++;
          break;
        case 'CANCELLED':
          cancelled++;
          break;
      }
    }

    const parts: string[] = [];
    if (waiting > 0) parts.push(pc.white(`${waiting} waiting`));
    if (running > 0) parts.push(pc.blue(`${running} running`));
    if (passed > 0) parts.push(pc.green(`${passed} passed`));
    if (failed > 0) parts.push(pc.red(`${failed} failed`));
    if (cancelled > 0) parts.push(pc.yellow(`${cancelled} cancelled`));

    return ` ... and ${remaining.length} more: ${parts.join(', ')}`;
  }

  private displayFlowsWithLimit(
    flows: MaestroFlowInfo[],
    previousFlowStatus: Map<number, MaestroFlowStatus>,
    hasFailures: boolean = false,
  ): number {
    this.flowAttempts = this.computeFlowAttempts(flows);
    const maxFlows = this.getMaxDisplayableFlows();
    const displayFlows = flows.slice(0, maxFlows);
    let linesWritten = 0;

    for (const flow of displayFlows) {
      linesWritten += this.displayFlowRow(flow, false, hasFailures);
      previousFlowStatus.set(flow.id, flow.status);
    }

    // Show summary for remaining flows
    if (flows.length > maxFlows) {
      const summary = this.getRemainingSummary(flows, maxFlows);
      console.log(pc.dim(summary));
      linesWritten++;
    }

    return linesWritten;
  }

  /**
   * Builds the (dimmed) header and separator lines for the flows table. When
   * `hasFailures` is set, the "Fail reason" column is appended.
   */
  private buildFlowsTableHeader(hasFailures: boolean): {
    header: string;
    separator: string;
  } {
    let header = ` ${'Duration'.padEnd(10)} ${'Status'.padEnd(10)} Flow`;
    let separator = ` ${'─'.repeat(10)} ${'─'.repeat(10)} ${'─'.repeat(30)}`;

    if (hasFailures) {
      header += '                              Fail reason';
      separator += ` ${'─'.repeat(Math.min(80, this.getFailReasonWidth()))}`;
    }

    return { header: pc.dim(header), separator: pc.dim(separator) };
  }

  private displayFlowsTableHeader(hasFailures: boolean = false): void {
    const { header, separator } = this.buildFlowsTableHeader(hasFailures);
    console.log(header);
    console.log(separator);
    this.flowTableHasFailuresColumn = hasFailures;
  }

  /**
   * Builds the single-line representation of a flow row: duration, status, the
   * (padded) flow name, and — when the flow has failed — its first error
   * message inline. Shared by the static render (displayFlowRow) and the live
   * in-place updates (updateFlowsInPlace) so the fail reason shows
   * consistently, including while a retry is still running.
   */
  private buildFlowRowLine(
    flow: MaestroFlowInfo,
    hasFailures: boolean,
  ): string {
    const duration = this.calculateFlowDuration(flow).padEnd(10);
    const statusDisplay = this.getFlowStatusDisplay(flow);
    // Pad based on display text length, add extra for color codes
    const statusPadded =
      statusDisplay.colored +
      ' '.repeat(Math.max(0, 10 - statusDisplay.text.length));

    // Same rule as the status column: FAILED, or DONE without success.
    const isFailed = this.isFlowFailed(flow);
    const errorMessages = flow.error_messages || [];
    const rawError =
      hasFailures && isFailed && errorMessages.length > 0
        ? this.singleLine(errorMessages[0])
        : '';
    // With a fail reason the name keeps its 30-column slot (so the reason
    // lines up under its header) and the reason is cut to what is left of the
    // line: a wrapped row breaks the cursor-up math of the in-place updates.
    // Without one, a long name may use the whole line.
    const firstError = rawError
      ? this.truncateForRow(rawError, this.getFailReasonWidth())
      : '';
    const maxName = firstError
      ? Math.min(30, this.getMaxNameLength(0))
      : this.getMaxNameLength(0);
    const name = this.truncateForRow(this.flowRowName(flow), maxName).padEnd(
      Math.min(30, maxName),
    );

    // Build the main row (colorize the retry marker after padding so the
    // column-width math stays based on the plain glyph).
    let row = ` ${duration} ${statusPadded} ${this.colorizeRetryIcon(name)}`;

    // Add first error message on the same line if failed and has errors
    if (firstError) {
      row += ` ${pc.red(firstError)}`;
    }

    return row;
  }

  private displayFlowRow(
    flow: MaestroFlowInfo,
    isUpdate: boolean = false,
    hasFailures: boolean = false,
  ): number {
    const row = this.buildFlowRowLine(flow, hasFailures);

    let linesWritten = 0;
    const isFailed = this.isFlowFailed(flow);
    const errorMessages = flow.error_messages || [];

    if (isUpdate) {
      process.stdout.write(`\r${row}`);
    } else {
      console.log(row);
    }
    linesWritten++;

    // Display remaining error messages on continuation lines
    if (!isUpdate && hasFailures && isFailed && errorMessages.length > 1) {
      // Indent to align with the Fail reason column: Duration(11) + Status(11) + Test(31) = 53 chars
      const indent = ' '.repeat(53);
      for (let i = 1; i < errorMessages.length; i++) {
        const message = this.truncateForRow(
          this.singleLine(errorMessages[i]),
          this.getFailReasonWidth(),
        );
        console.log(`${indent} ${pc.red(message)}`);
        linesWritten++;
      }
    }

    return linesWritten;
  }

  private displayFlowsTable(
    flows: MaestroFlowInfo[],
    previousFlowStatus: Map<number, MaestroFlowStatus>,
    showHeader: boolean,
    hasFailures: boolean = false,
  ): number {
    if (showHeader) {
      this.displayFlowsTableHeader(hasFailures);
    }

    let linesWritten = 0;

    for (const flow of flows) {
      const prevStatus = previousFlowStatus.get(flow.id);
      const isNewFlow = prevStatus === undefined;

      if (isNewFlow) {
        linesWritten += this.displayFlowRow(flow, false, hasFailures);
      }

      previousFlowStatus.set(flow.id, flow.status);
    }

    return linesWritten;
  }

  /**
   * Starts the flow-table animation loop. Re-renders the cached flow rows at
   * `FLOW_ANIMATION_MS` so WAITING/RUNNING spinner frames advance between
   * (much slower) polls. Calling while already running is a no-op.
   */
  private startFlowAnimation(
    previousFlowStatus: Map<number, MaestroFlowStatus>,
  ): void {
    if (this.flowAnimationTimer || !utils.isInteractive()) return;
    this.flowAnimationTimer = setInterval(() => {
      const hasActive = this.latestFlows.some(
        (f) => f.status === 'WAITING' || f.status === 'READY',
      );
      if (!hasActive) return;
      this.flowAnimationFrame =
        (this.flowAnimationFrame + 1) % FLOW_SPINNER_FRAMES.length;
      this.latestDisplayedLineCount = this.updateFlowsInPlace(
        this.latestFlows,
        previousFlowStatus,
        this.latestDisplayedLineCount,
      );
    }, FLOW_ANIMATION_MS);
    this.flowAnimationTimer.unref?.();
  }

  private stopFlowAnimation(): void {
    if (this.flowAnimationTimer) {
      clearInterval(this.flowAnimationTimer);
      this.flowAnimationTimer = null;
    }
  }

  protected stopAnimations(): void {
    this.stopFlowAnimation();
  }

  private appendHeaderPrinted = false;

  /**
   * Non-interactive output: prints the table header once, then one row per
   * flow attempt as it finishes (with its fail reason), never rewriting a
   * line. Readable as a plain log, e.g. in CI.
   */
  private appendFinishedFlows(
    flows: MaestroFlowInfo[],
    previousFlowStatus: Map<number, MaestroFlowStatus>,
  ): void {
    this.flowAttempts = this.computeFlowAttempts(flows);
    const terminal = (s: MaestroFlowStatus | undefined) =>
      s === 'DONE' || s === 'FAILED' || s === 'CANCELLED';
    for (const flow of flows) {
      const before = previousFlowStatus.get(flow.id);
      previousFlowStatus.set(flow.id, flow.status);
      if (!terminal(flow.status) || terminal(before)) continue;
      if (!this.appendHeaderPrinted) {
        const { header, separator } = this.buildFlowsTableHeader(true);
        console.log(header);
        console.log(separator);
        this.appendHeaderPrinted = true;
      }
      console.log(this.buildFlowRowLine(flow, true));
    }
  }

  private updateFlowsInPlace(
    flows: MaestroFlowInfo[],
    previousFlowStatus: Map<number, MaestroFlowStatus>,
    displayedLineCount: number,
  ): number {
    this.flowAttempts = this.computeFlowAttempts(flows);
    const maxFlows = this.getMaxDisplayableFlows();
    const displayFlows = flows.slice(0, maxFlows);
    const hasRemaining = flows.length > maxFlows;
    const hasFailures = this.hasAnyFlowFailed(flows);

    // If failures appeared after the header was first drawn (e.g. mid-run, or
    // when re-rendering during a retry), redraw the header to add the "Fail
    // reason" column. This also moves the cursor back up to the first flow row.
    // Otherwise just move up by the number of lines we PREVIOUSLY displayed.
    if (hasFailures && !this.flowTableHasFailuresColumn) {
      const { header, separator } = this.buildFlowsTableHeader(true);
      process.stdout.write(`\x1b[${displayedLineCount + 2}A`);
      process.stdout.write('\x1b[2K');
      console.log(header);
      process.stdout.write('\x1b[2K');
      console.log(separator);
      this.flowTableHasFailuresColumn = true;
    } else if (displayedLineCount > 0) {
      process.stdout.write(`\x1b[${displayedLineCount}A`);
    }

    let linesWritten = 0;

    // Redraw displayed flows. buildFlowRowLine appends the first error message
    // inline for failed flows so fail reasons stay visible during live updates
    // (including while a retry re-runs the failed flows).
    for (const flow of displayFlows) {
      const row = this.buildFlowRowLine(flow, hasFailures);
      process.stdout.write(`\r\x1b[2K${row}\n`);

      previousFlowStatus.set(flow.id, flow.status);
      linesWritten++;
    }

    // Update or add summary line for remaining flows
    if (hasRemaining) {
      const summary = this.getRemainingSummary(flows, maxFlows);
      process.stdout.write(`\r\x1b[K${pc.dim(summary)}\n`);
      linesWritten++;
    }

    // Return the number of lines we wrote
    return linesWritten;
  }

  private async fetchReports(runs: MaestroRunInfo[]): Promise<void> {
    const reportFormat = this.options.report;
    const outputDir = this.options.reportOutputDir;

    if (!reportFormat || !outputDir) {
      return;
    }

    if (!this.options.quiet) {
      logger.info(`Fetching ${reportFormat} reports...`);
    }

    for (const run of runs) {
      try {
        let reportEndpoint: string;
        let reportKey: string;
        switch (reportFormat) {
          case 'junit':
          case 'allure':
            // Allure results are derived client-side from the JUnit XML.
            reportEndpoint = 'junit_report';
            reportKey = 'junit_report';
            break;
          case 'html-detailed':
            reportEndpoint = 'html_report_detailed';
            reportKey = 'html_report_detailed';
            break;
          case 'html':
          default:
            reportEndpoint = 'html_report';
            reportKey = 'html_report';
            break;
        }

        const response = await axios.get(
          `${this.URL}/${this.appId}/${run.id}/${reportEndpoint}`,
          {
            headers: {
              'User-Agent': utils.getUserAgent(),
            },
            auth: {
              username: this.credentials.userName,
              password: this.credentials.accessKey,
            },
            timeout: HTTP.TIMEOUT_MS,
          },
        );

        // Check for version update notification
        const latestVersion = response.headers?.['x-testingbotctl-version'];
        utils.checkForUpdate(latestVersion);

        // Extract the report content from the JSON response
        const reportContent = response.data[reportKey];

        if (!reportContent) {
          logger.error(`No ${reportFormat} report found for run ${run.id}`);
          continue;
        }

        if (reportFormat === 'allure') {
          const results = junitToAllureResults(reportContent, {
            runId: run.id,
            device: this.getRunDisplayName(run),
            platform: run.capabilities.platformName,
            osVersion: run.environment?.version ?? run.capabilities.version,
            startedAt: run.flows?.[0]?.requested_at,
          });
          const dir = await writeAllureResults(outputDir, results);
          if (!this.options.quiet) {
            logger.info(
              `  Saved ${results.length} Allure result(s) for run ${run.id} to ${dir}`,
            );
          }
          continue;
        }

        const fileExtension = reportFormat === 'junit' ? 'xml' : 'html';
        const fileName = `report_run_${run.id}.${fileExtension}`;
        const filePath = path.join(outputDir, fileName);

        await fs.promises.writeFile(filePath, reportContent, 'utf-8');

        if (!this.options.quiet) {
          logger.info(`  Saved report for run ${run.id}: ${filePath}`);
        }
      } catch (error) {
        logger.error(
          `Failed to fetch report for run ${run.id}: ${error instanceof Error ? error.message : error}`,
        );
      }
    }

    if (reportFormat === 'allure' && !this.options.quiet) {
      logger.info(
        `  Render the report with: allure serve ${path.join(outputDir, 'allure-results')}`,
      );
    }
  }

  private async getRunDetails(runId: number): Promise<MaestroRunDetails> {
    try {
      return await this.withRetry(
        `Getting run details for run ${runId}`,
        async () => {
          const response = await axios.get(
            `${this.URL}/${this.appId}/${runId}`,
            {
              headers: {
                'User-Agent': utils.getUserAgent(),
              },
              auth: {
                username: this.credentials.userName,
                password: this.credentials.accessKey,
              },
              timeout: HTTP.TIMEOUT_MS,
            },
          );

          const latestVersion = response.headers?.['x-testingbotctl-version'];
          utils.checkForUpdate(latestVersion);

          return response.data;
        },
      );
    } catch (error) {
      throw await this.handleErrorWithDiagnostics(
        error,
        `Failed to get run details for run ${runId}`,
      );
    }
  }

  private async waitForArtifactsSync(
    runId: number,
  ): Promise<MaestroRunDetails> {
    const maxAttempts = 60; // 5 minutes max wait for artifacts
    let attempts = 0;

    while (attempts < maxAttempts) {
      const details = await this.getRunDetails(runId);
      if (details.assets_synced) {
        return details;
      }
      attempts++;
      await this.sleep(this.MIN_POLL_INTERVAL_MS);
    }

    throw new TestingBotError(
      `Timed out waiting for artifacts to sync for run ${runId}`,
    );
  }

  private async generateArtifactZipName(outputDir: string): Promise<string> {
    if (!this.options.name) {
      // Generate unique name with timestamp
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      return `maestro_artifacts_${timestamp}.zip`;
    }

    const baseName = this.options.name.replace(/[^a-zA-Z0-9_-]/g, '_');
    const fileName = `${baseName}.zip`;
    const filePath = path.join(outputDir, fileName);

    try {
      await fs.promises.access(filePath);
      // File exists, append timestamp
      return `${baseName}_${Date.now()}.zip`;
    } catch {
      // File doesn't exist, use base name
      return fileName;
    }
  }

  private sanitizeFlowDirName(name: string | undefined): string {
    if (!name) return '';
    let s = name.replace(/[^A-Za-z0-9._-]+/g, '_');
    s = s.replace(/_+/g, '_');
    s = s.replace(/^[_.-]+|[_.-]+$/g, '');
    if (s.length > 64) s = s.slice(0, 64).replace(/[_.-]+$/, '');
    return s;
  }

  private buildFlowDirNames(
    entries: Array<{ runId: number; flow: MaestroFlowInfo }>,
    reserved: Set<string> = new Set(),
  ): Map<string, string> {
    const baseNames = new Map<string, string>();
    const counts = new Map<string, number>();

    for (const r of reserved) {
      counts.set(r, 1);
    }

    for (const { runId, flow } of entries) {
      const sanitized = this.sanitizeFlowDirName(flow.name);
      const base = sanitized || `flow_${flow.id}`;
      baseNames.set(`${runId}:${flow.id}`, base);
      counts.set(base, (counts.get(base) || 0) + 1);
    }

    const result = new Map<string, string>();
    for (const { runId, flow } of entries) {
      const key = `${runId}:${flow.id}`;
      const base = baseNames.get(key)!;
      const collides = (counts.get(base) || 0) > 1;
      result.set(key, collides ? `${base}_${runId}_${flow.id}` : base);
    }
    return result;
  }

  private async downloadAssetBundle(
    assets: MaestroRunAssets,
    targetDir: string,
  ): Promise<void> {
    if (assets.logs && Object.keys(assets.logs).length > 0) {
      const logsDir = path.join(targetDir, 'logs');
      await fs.promises.mkdir(logsDir, { recursive: true });

      for (const [logName, logUrl] of Object.entries(assets.logs)) {
        const logFileName = `${logName}.txt`;
        const logPath = path.join(logsDir, logFileName);

        try {
          await downloadToFile(logUrl, logPath);
          if (!this.options.quiet) {
            logger.info(`    Downloaded log: ${logFileName}`);
          }
        } catch (error) {
          logger.error(
            `    Failed to download log ${logFileName}: ${error instanceof Error ? error.message : error}`,
          );
        }
      }
    }

    if (assets.video && typeof assets.video === 'string') {
      const videoDir = path.join(targetDir, 'video');
      await fs.promises.mkdir(videoDir, { recursive: true });

      const videoPath = path.join(videoDir, 'video.mp4');
      try {
        await downloadToFile(assets.video, videoPath);
        if (!this.options.quiet) {
          logger.info(`    Downloaded video: video.mp4`);
        }
      } catch (error) {
        logger.error(
          `    Failed to download video: ${error instanceof Error ? error.message : error}`,
        );
      }
    }

    if (this.options.maestroOutput && assets.maestro_output) {
      await this.downloadMaestroOutput(assets.maestro_output, targetDir);
    }

    if (assets.screenshots && assets.screenshots.length > 0) {
      const screenshotsDir = path.join(targetDir, 'screenshots');
      await fs.promises.mkdir(screenshotsDir, { recursive: true });

      for (let i = 0; i < assets.screenshots.length; i++) {
        const screenshotUrl = assets.screenshots[i];
        const screenshotFileName = `screenshot_${i}.png`;
        const screenshotPath = path.join(screenshotsDir, screenshotFileName);

        try {
          await downloadToFile(screenshotUrl, screenshotPath);
          if (!this.options.quiet) {
            logger.info(`    Downloaded screenshot: ${screenshotFileName}`);
          }
        } catch (error) {
          logger.error(
            `    Failed to download screenshot ${screenshotFileName}: ${error instanceof Error ? error.message : error}`,
          );
        }
      }
    }
  }

  /**
   * --maestro-output: unpacks the session's Maestro output into
   * <targetDir>/maestro-output, keeping its paths so the artifacts commands.json
   * lists resolve. tar ships with macOS, Linux and Windows 10+, and refuses
   * absolute and ".." member names by default.
   */
  private async downloadMaestroOutput(
    url: string,
    targetDir: string,
  ): Promise<void> {
    const outputDir = path.join(targetDir, 'maestro-output');
    const archive = path.join(targetDir, 'maestro-output.tar');
    try {
      await downloadToFile(url, archive);
      await fs.promises.mkdir(outputDir, { recursive: true });
      await execFileAsync('tar', ['-xf', archive, '-C', outputDir], {
        timeout: 120000,
      });
      if (!this.options.quiet) {
        logger.info(`    Extracted Maestro output: maestro-output/`);
      }
    } catch (error) {
      logger.error(
        `    Failed to download Maestro output: ${error instanceof Error ? error.message : error}`,
      );
    } finally {
      await fs.promises.rm(archive, { force: true }).catch(() => undefined);
    }
  }

  private async downloadArtifacts(runs: MaestroRunInfo[]): Promise<void> {
    if (!this.options.downloadArtifacts) return;

    // Filter runs based on download mode
    const downloadMode = this.options.downloadArtifacts;
    const runsToDownload =
      downloadMode === 'failed'
        ? runs.filter((run) => !this.runPassed(run))
        : runs;

    if (runsToDownload.length === 0) {
      if (!this.options.quiet) {
        if (downloadMode === 'failed') {
          logger.info('No failed runs to download artifacts for.');
        } else {
          logger.info('No runs to download artifacts for.');
        }
      }
      return;
    }

    if (!this.options.quiet) {
      if (downloadMode === 'failed') {
        logger.info(
          `Downloading artifacts for ${runsToDownload.length} failed run(s)...`,
        );
      } else {
        logger.info('Downloading artifacts...');
      }
    }

    const outputDir = this.options.artifactsOutputDir || process.cwd();

    const tempDir = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), 'testingbot-maestro-artifacts-'),
    );

    try {
      const runDetailsList: Array<{
        run: MaestroRunInfo;
        details: MaestroRunDetails;
      }> = [];

      // With --download-artifacts failed, only the failed attempts of a run
      // that failed: its passing flows are the bulk of the download and not
      // what anyone is after. A run without flows (legacy) has only its own
      // run-level bundle.
      const failedAttemptIds = new Set(
        runsToDownload.flatMap((run) =>
          (run.flows ?? [])
            .filter((flow) => this.isFlowFailed(flow))
            .map((flow) => flow.id),
        ),
      );
      const wantFlow = (flow: MaestroFlowInfo): boolean =>
        (downloadMode !== 'failed' || failedAttemptIds.has(flow.id)) &&
        (!this.artifactFlowIds || this.artifactFlowIds.has(flow.id));
      // A --flow selection is about those flows only: the run's own bundle
      // (whole-session video, logs) and its combined report are left out.
      const wantRunLevel = !this.artifactFlowIds;

      for (const run of runsToDownload) {
        if (!this.options.quiet) {
          logger.info(`  Waiting for artifacts sync for run ${run.id}...`);
        }
        try {
          const details = await this.waitForArtifactsSync(run.id);
          runDetailsList.push({ run, details });
        } catch (error) {
          logger.error(
            `Failed to download artifacts for run ${run.id}: ${error instanceof Error ? error.message : error}`,
          );
        }
      }

      const multiRun = runDetailsList.length > 1;
      const runReportName = (runId: number): string =>
        multiRun ? `report_${runId}.xml` : 'report.xml';
      const runAssetsDirName = (runId: number): string =>
        multiRun ? `run_${runId}` : '';

      for (const entry of runDetailsList) {
        entry.details = {
          ...entry.details,
          flows: (entry.details.flows || []).filter(wantFlow),
          ...(wantRunLevel ? {} : { assets: undefined, report: undefined }),
        };
      }

      const reservedNames = new Set<string>();
      for (const { run, details } of runDetailsList) {
        if (details.report) reservedNames.add(runReportName(run.id));
        if (details.assets) {
          const dir = runAssetsDirName(run.id);
          if (dir) reservedNames.add(dir);
        }
      }

      const flowEntries = runDetailsList.flatMap(({ run, details }) =>
        (details.flows || [])
          .filter((flow) => flow.assets)
          .map((flow) => ({ runId: run.id, flow })),
      );
      const flowDirNames = this.buildFlowDirNames(flowEntries, reservedNames);

      for (const { run, details } of runDetailsList) {
        const flowsWithAssets = (details.flows || []).filter(
          (flow) => flow.assets,
        );

        if (!details.assets && flowsWithAssets.length === 0) {
          if (!this.options.quiet) {
            logger.info(`  No artifacts available for run ${run.id}`);
          }
          continue;
        }

        if (details.assets) {
          const dirName = runAssetsDirName(run.id);
          const targetDir = dirName ? path.join(tempDir, dirName) : tempDir;
          if (dirName) {
            await fs.promises.mkdir(targetDir, { recursive: true });
          }
          await this.downloadAssetBundle(details.assets, targetDir);
        }

        for (const flow of flowsWithAssets) {
          const flowDirName = flowDirNames.get(`${run.id}:${flow.id}`)!;
          const flowDir = path.join(tempDir, flowDirName);
          await fs.promises.mkdir(flowDir, { recursive: true });
          await this.downloadAssetBundle(flow.assets!, flowDir);

          if (flow.report) {
            const flowReportPath = path.join(flowDir, 'report.xml');
            try {
              await fs.promises.writeFile(flowReportPath, flow.report, 'utf-8');
              if (!this.options.quiet) {
                logger.info(`    Saved ${flowDirName}/report.xml`);
              }
            } catch (error) {
              logger.error(
                `    Failed to save report.xml for ${flowDirName}: ${error instanceof Error ? error.message : error}`,
              );
            }
          }
        }

        if (details.report) {
          const reportName = runReportName(run.id);
          const reportPath = path.join(tempDir, reportName);
          try {
            await fs.promises.writeFile(reportPath, details.report, 'utf-8');
            if (!this.options.quiet) {
              logger.info(`    Saved ${reportName}`);
            }
          } catch (error) {
            logger.error(
              `    Failed to save ${reportName}: ${error instanceof Error ? error.message : error}`,
            );
          }
        }

        if (!this.options.quiet) {
          logger.info(`  Artifacts for run ${run.id} downloaded`);
        }
      }

      const zipFileName = await this.generateArtifactZipName(outputDir);
      const zipFilePath = path.join(outputDir, zipFileName);

      if (!this.options.quiet) {
        logger.info(`Creating artifacts zip: ${zipFileName}`);
      }

      await this.createZipFromDirectory(tempDir, zipFilePath);

      if (!this.options.quiet) {
        logger.info(`Artifacts saved to: ${zipFilePath}`);
      }
    } finally {
      try {
        await fs.promises.rm(tempDir, { recursive: true, force: true });
      } catch {
        // Ignore cleanup errors
      }
    }
  }

  /** What --cancel-previous did, as the run response reports it. */
  private logCancelledPrevious(cancelled: {
    run_ids?: number[];
    skipped?: string;
  }): void {
    if (cancelled.skipped) {
      logger.warn(
        `--cancel-previous: nothing cancelled, ${cancelled.skipped}.`,
      );
      return;
    }
    const ids = cancelled.run_ids ?? [];
    if (this.options.quiet) return;
    logger.info(
      ids.length > 0
        ? `Cancelled ${ids.length} run(s) of the previous push: ${ids.join(', ')}`
        : 'No runs of a previous push were still running.',
    );
  }

  private async createZipFromDirectory(
    sourceDir: string,
    zipPath: string,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const output = fs.createWriteStream(zipPath);
      const archive = archiver('zip', { zlib: { level: 9 } });

      output.on('close', () => resolve());
      output.on('error', (err) => reject(err));
      archive.on('error', (err) => reject(err));

      archive.pipe(output);
      archive.directory(sourceDir, false);
      archive.finalize();
    });
  }

  private connectToUpdateServer(): void {
    if (!this.updateServer || !this.updateKey || this.options.quiet) {
      return;
    }

    try {
      this.socket = io(this.updateServer, {
        transports: ['websocket'],
        reconnection: true,
        reconnectionAttempts: SOCKET.RECONNECTION_ATTEMPTS,
        reconnectionDelay: SOCKET.RECONNECTION_DELAY_MS,
        timeout: SOCKET.TIMEOUT_MS,
        // The WebSocket bypasses the global agent that --proxy installs.
        ...(proxyAgent() && { agent: proxyAgent() as unknown as string }),
      });

      this.socket.on('connect', () => {
        // Join the room for this test run
        this.socket?.emit('join', this.updateKey);
      });

      this.socket.on('maestro_data', (data: string) => {
        this.handleMaestroData(data);
      });

      this.socket.on('maestro_error', (data: string) => {
        this.handleMaestroError(data);
      });

      this.socket.on('connect_error', (err: Error) => {
        if (!this.socketFallbackWarned) {
          this.socketFallbackWarned = true;
          logger.warn(
            'Real-time log stream unavailable, falling back to polling.',
          );
          logger.debug(
            `Socket connect_error: ${err?.message ?? 'unknown error'}`,
          );
        }
        this.disconnectFromUpdateServer();
      });
    } catch {
      // Socket connection failed, continue without real-time updates
      this.socket = null;
    }
  }

  private disconnectFromUpdateServer(): void {
    if (this.socket) {
      this.socket.disconnect();
      this.socket = null;
    }
  }

  private handleMaestroData(data: string): void {
    try {
      const message: MaestroSocketMessage = JSON.parse(data);
      if (message.payload) {
        // Clear the spinner line before printing output
        this.spinner.clearLine();
        // Print the Maestro output, trimming trailing newlines
        process.stdout.write(message.payload);
      }
    } catch {
      // Invalid JSON, ignore
    }
  }

  private handleMaestroError(data: string): void {
    try {
      const message: MaestroSocketMessage = JSON.parse(data);
      if (message.payload) {
        // Clear the spinner line before printing error
        this.spinner.clearLine();
        // Print the error output
        process.stderr.write(message.payload);
      }
    } catch {
      // Invalid JSON, ignore
    }
  }
}
