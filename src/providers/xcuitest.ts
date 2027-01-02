import { maskEnv } from '../utils/secret_env';
import XCUITestOptions from '../models/xcuitest_options';
import logger from '../logger';
import Credentials from '../models/credentials';
import axios from 'axios';
import fs from 'node:fs';
import path from 'node:path';
import pc from 'picocolors';
import { io, Socket } from 'socket.io-client';
import { proxyAgent } from '../utils/proxy';
import TestingBotError from '../models/testingbot_error';
import utils from '../utils';
import BaseProvider, { ProviderResult } from './base_provider';
import { setTitle } from '../ui/terminal-title';
import { linkUrl } from '../ui/terminal';
import { HTTP, SOCKET } from '../config/constants';
import { downloadSessionArtifacts } from '../utils/session_artifacts';

export interface XCUITestRunEnvironment {
  device?: string;
  name?: string;
  version?: string;
}

export interface XCUITestRunInfo {
  id: number;
  status: 'WAITING' | 'READY' | 'DONE' | 'FAILED';
  capabilities: {
    deviceName: string;
    platformName: string;
    version?: string;
  };
  environment?: XCUITestRunEnvironment;
  // The API returns a boolean here; older/other endpoints may use 1/0.
  success: number | boolean;
  report?: string;
  // The status payload nests the live session under `test`; the run-level
  // `report` field is generally absent here (reports are fetched separately
  // via the html_report / junit_report endpoints when --report is used).
  test?: {
    sessionId?: string;
    environment?: XCUITestRunEnvironment;
  };
}

export interface XCUITestStatusResponse {
  runs: XCUITestRunInfo[];
  success: boolean;
  completed: boolean;
}

export type XCUITestResult = ProviderResult<XCUITestRunInfo>;

export interface XCUITestSocketMessage {
  id: number;
  payload: string;
}

export default class XCUITest extends BaseProvider<XCUITestOptions> {
  protected readonly URL =
    'https://api.testingbot.com/v1/app-automate/xcuitest';
  protected readonly jsonProvider = 'xcuitest' as const;

  private socket: Socket | null = null;
  private updateServer: string | null = null;
  private updateKey: string | null = null;
  private socketFallbackWarned = false;

  public constructor(credentials: Credentials, options: XCUITestOptions) {
    super(credentials, options);
  }

  private async validate(): Promise<boolean> {
    if (this.options.app === undefined) {
      throw new TestingBotError(`app option is required`);
    }

    if (this.options.testApp === undefined) {
      throw new TestingBotError(`testApp option is required`);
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
        'Cannot use --retry with --async mode. Retrying a failed test requires waiting for results.',
      );
    }

    // Validate report options
    if (this.options.report && !this.options.reportOutputDir) {
      throw new TestingBotError(
        `--report-output-dir is required when --report is specified`,
      );
    }

    // Validate file access in parallel for better performance
    const fileChecks = [
      fs.promises.access(this.options.app, fs.constants.R_OK).catch(() => {
        throw new TestingBotError(
          `Provided app path does not exist ${this.options.app}`,
        );
      }),
      fs.promises.access(this.options.testApp, fs.constants.R_OK).catch(() => {
        throw new TestingBotError(
          `testApp path does not exist ${this.options.testApp}`,
        );
      }),
    ];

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
   * Only with --real-device: without it, an .ipa is accepted as before and the
   * API picks the device.
   */
  private checkRealDeviceBuild(): void {
    if (!this.options.realDevice) return;
    this.checkAppsFor([this.options.app], [this.options.getCapabilities()]);
  }

  public async run(): Promise<XCUITestResult> {
    if (!(await this.validate())) {
      return {
        success: false,
        outcome: 'error',
        error: 'Validation failed',
        runs: [],
      };
    }

    if (this.options.dryRun) {
      const capabilities = this.options.getCapabilities();
      this.checkRealDeviceBuild();
      const xcuitestOptions = this.options.getXCUITestOptions();
      const metadata = this.options.metadata;

      this.printDryRunSummary({
        provider: 'XCUITest',
        apiUrl: this.URL,
        uploads: [
          {
            label: 'App',
            filePath: this.options.app,
            endpoint: `${this.URL}/app`,
          },
          {
            label: 'Test App',
            filePath: this.options.testApp,
            endpoint: `${this.URL}/<appId>/tests`,
          },
        ],
        runPayload: {
          capabilities: [capabilities],
          ...(xcuitestOptions && { options: maskEnv(xcuitestOptions) }),
          ...(metadata && { metadata }),
          ...(this.options.priority && { priority: this.options.priority }),
        },
      });

      return { success: true, outcome: 'dry-run', runs: [] };
    }

    try {
      this.checkRealDeviceBuild();

      // Quick connectivity check before starting uploads
      await this.ensureConnectivity();

      setTitle('xcuitest');
      if (!this.options.quiet) {
        logger.info('Uploading XCUITest App');
      }
      setTitle('xcuitest · uploading app');
      await this.uploadApp();

      if (!this.options.quiet) {
        logger.info('Uploading XCUITest Test App');
      }
      setTitle('xcuitest · uploading test app');
      await this.uploadTestApp();

      if (this.options.tunnel && this.options.async) {
        throw new TestingBotError(
          'Cannot use --tunnel with --async mode. The tunnel would close when the CLI exits. Use a standalone tunnel instead.',
        );
      }

      await this.startTunnel();

      if (!this.options.quiet) {
        logger.info('Running XCUITests');
      }
      setTitle('xcuitest · queued');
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

      // Set up signal handlers before waiting for completion
      this.setupSignalHandlers();

      // Connect to real-time update server (unless --quiet is specified)
      this.connectToUpdateServer();

      if (!this.options.quiet) {
        logger.info('Waiting for test results...');
        logger.info(
          `Watch in realtime: ${linkUrl(this.dashboardUrl() as string)}`,
        );
        this.printKeyHint();
      }
      const result = await this.retryFailedRuns(await this.waitForCompletion());

      // Reports and artifacts describe the final attempt of each run.
      if (this.options.report && this.options.reportOutputDir) {
        await this.fetchReports(result.runs);
      }
      if (this.options.downloadArtifacts) {
        await downloadSessionArtifacts({
          provider: 'xcuitest',
          credentials: this.credentials,
          runs: result.runs.map((run) => ({
            id: run.id,
            passed: this.isRunSuccessful(run.success),
            sessionId: run.test?.sessionId,
            device: this.getRunDisplayName(run),
          })),
          mode: this.options.downloadArtifacts,
          outputDir: this.options.artifactsOutputDir || process.cwd(),
          name: this.options.name,
          quiet: this.options.quiet,
        });
      }

      // Clean up
      this.disconnectFromUpdateServer();
      this.removeSignalHandlers();
      await this.stopTunnel();

      return result;
    } catch (error) {
      // Clean up on error
      this.spinner.stop();
      this.disconnectFromUpdateServer();
      this.removeSignalHandlers();
      await this.stopTunnel();
      setTitle('xcuitest · ✘ error');

      logger.error(error instanceof Error ? error.message : error);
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

  private async uploadApp() {
    const result = await this.upload.upload({
      filePath: this.options.app,
      url: `${this.URL}/app`,
      credentials: this.credentials,
      contentType: 'application/octet-stream',
      showProgress: !this.options.quiet,
      validateZipFormat: true,
    });

    this.appId = result.id;
    return true;
  }

  private async uploadTestApp() {
    await this.upload.upload({
      filePath: this.options.testApp,
      url: `${this.URL}/${this.appId}/tests`,
      credentials: this.credentials,
      contentType: 'application/zip',
      showProgress: !this.options.quiet,
      validateZipFormat: true,
    });

    return true;
  }

  private async runTests() {
    try {
      const capabilities = this.options.getCapabilities();
      const xcuitestOptions = this.options.getXCUITestOptions();
      const metadata = this.options.metadata;

      const response = await this.startRunsOnce(
        'Starting the XCUITest run',
        1,
        (idempotency) =>
          axios.post(
            `${this.URL}/${this.appId}/run`,
            {
              capabilities: [capabilities],
              ...(xcuitestOptions && { options: xcuitestOptions }),
              ...(metadata && { metadata }),
              ...(this.options.priority && { priority: this.options.priority }),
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

      if (result.success === false) {
        const errorMessage =
          result.errors?.join('\n') || result.error || 'Unknown error';
        throw new TestingBotError(`Running XCUITest failed`, {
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
        'Running XCUITest failed',
      );
    }
  }

  private async getStatus(): Promise<XCUITestStatusResponse> {
    try {
      return await this.withRetry('Getting XCUITest status', async () => {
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
          logger.debug(
            `API response: ${JSON.stringify(maskEnv(response.data), null, 2)}`,
          );
        }

        return response.data;
      });
    } catch (error) {
      throw await this.handleErrorWithDiagnostics(
        error,
        'Failed to get XCUITest status',
      );
    }
  }

  /** Which --retry round is running: 0 is the first attempt. */
  private retryRound = 0;

  private async waitForCompletion(): Promise<XCUITestResult> {
    this.startWaitClock();
    const startTime = Date.now();
    const previousStatus: Map<number, XCUITestRunInfo['status']> = new Map();
    let pollInterval = this.MIN_POLL_INTERVAL_MS;
    let previousSignature: string | null = null;

    while (true) {
      if (this.isShuttingDown) {
        throw new TestingBotError('Test run cancelled by user');
      }

      const status = await this.getStatus();
      const runs = this.currentRuns(status.runs);
      const completed =
        runs.length > 0 && !runs.some((run) => this.isRunBusy(run.status));

      // Track active run IDs for graceful shutdown
      this.activeRunIds = runs
        .filter((run) => run.status !== 'DONE' && run.status !== 'FAILED')
        .map((run) => run.id);

      // A failure counts once its run has no retries left: on the last
      // --retry round (or the only round without --retry).
      if (
        this.options.failFast &&
        !this.failFastStopped &&
        this.retryRound >= this.options.retry
      ) {
        const failed = runs.find(
          (run) =>
            !this.isRunBusy(run.status) && !this.isRunSuccessful(run.success),
        );
        if (failed) {
          await this.stopAfterFailure(
            `Run ${failed.id} (${this.getRunDisplayName(failed)})`,
          );
        }
      }

      // Log current status of runs (unless quiet mode)
      if (!this.options.quiet) {
        this.displayRunStatus(runs, startTime, previousStatus);
      }

      // Runs are the only unit these APIs report: show runs finished.
      this.showProgress(
        runs.filter((r) => r.status === 'DONE' || r.status === 'FAILED').length,
        runs.length > 1 ? runs.length : 0,
        runs.filter(
          (r) =>
            (r.status === 'DONE' || r.status === 'FAILED') &&
            !this.isRunSuccessful(r.success),
        ).length,
      );

      const running = runs.find((r) => r.status === 'READY');
      if (running) {
        const device =
          running.environment?.name || running.capabilities.deviceName;
        setTitle(`xcuitest · running · ${device}`);
      }

      if (completed) {
        // The CLI prints the verdict as its summary card.
        this.spinner.stop();

        const allSucceeded = runs.every((run) =>
          this.isRunSuccessful(run.success),
        );

        if (allSucceeded) {
          setTitle('xcuitest · ✔ passed');
        } else {
          const failedRuns = runs.filter(
            (run) => !this.isRunSuccessful(run.success),
          );
          setTitle(`xcuitest · ✘ ${failedRuns.length} failed`);
          logger.error(`${failedRuns.length} test run(s) failed:`);
          for (const run of failedRuns) {
            // The status payload does not carry a report field (reports are
            // fetched separately via --report). Surface the session id so the
            // run can be located on the TestingBot dashboard.
            const sessionId = run.test?.sessionId;
            const detail =
              run.report ||
              (sessionId
                ? `session ${sessionId}`
                : 'see the TestingBot dashboard for details');
            logger.error(
              `  - Run ${run.id} (${this.getRunDisplayName(run)}): ${detail}`,
            );
          }
        }

        return {
          success: allSucceeded,
          outcome: allSucceeded ? 'passed' : 'failed',
          ...(this.failFastStopped && { error: this.failFastError }),
          runs,
        };
      }

      // Checked after getStatus() so a run that completes during the final
      // sleep is returned as success on the next iteration instead of being
      // misreported as a timeout.
      if (this.waitTimedOut()) {
        const error = await this.stopTimedOutRuns();
        setTitle('xcuitest · ✘ timed out');
        return { success: false, outcome: 'failed', error, runs };
      }

      const signature = JSON.stringify(
        runs.map((r) => [r.id, r.status, r.success]),
      );
      const changed = signature !== previousSignature;
      previousSignature = signature;
      pollInterval = this.computeNextPollInterval(pollInterval, changed);
      await this.sleep(pollInterval);
    }
  }

  /**
   * --retry: starts each failed run again on the same app, up to N times, and
   * waits for it. The failed attempt is superseded, so the result, reports and
   * artifacts are those of the last attempt.
   */
  private async retryFailedRuns(
    result: XCUITestResult,
  ): Promise<XCUITestResult> {
    const retries = this.options.retry;
    for (
      let attempt = 1;
      attempt <= retries && result.outcome === 'failed' && !result.error;
      attempt++
    ) {
      const failed = result.runs.filter(
        (run) => !this.isRunSuccessful(run.success),
      );
      for (const run of failed) this.supersededRunIds.add(run.id);
      if (!this.options.quiet) {
        logger.info(
          `Retrying ${failed.length} failed run(s) (attempt ${attempt}/${retries})...`,
        );
      }
      setTitle(`xcuitest · retry ${attempt}/${retries}`);
      this.retryRound = attempt;
      for (let i = 0; i < failed.length; i++) await this.runTests();
      result = await this.waitForCompletion();
    }
    return result;
  }

  private displayRunStatus(
    runs: XCUITestRunInfo[],
    startTime: number,
    previousStatus: Map<number, XCUITestRunInfo['status']>,
  ): void {
    const elapsedSeconds = Math.floor((Date.now() - startTime) / 1000);
    const elapsedStr = this.formatElapsedTime(elapsedSeconds);

    const activeMessages: string[] = [];

    for (const run of runs) {
      const prevStatus = previousStatus.get(run.id);
      const statusChanged = prevStatus !== run.status;
      previousStatus.set(run.id, run.status);

      const statusInfo = this.getStatusInfo(run.status, run.success);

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
  private getRunDisplayName(run: XCUITestRunInfo): string {
    return run.environment?.name || run.capabilities.deviceName;
  }

  private getStatusInfo(
    status: XCUITestRunInfo['status'],
    success?: number | boolean,
  ): {
    symbol: string;
    text: string;
  } {
    switch (status) {
      case 'WAITING':
        return { symbol: pc.yellow('◐'), text: 'Waiting for test to start' };
      case 'READY':
        return { symbol: pc.cyan('◑'), text: 'Running test' };
      case 'DONE':
        // DONE only means finished: the verdict is in `success`.
        return this.isRunSuccessful(success)
          ? { symbol: pc.green('✔'), text: 'Test passed' }
          : { symbol: pc.red('✘'), text: 'Test failed' };
      case 'FAILED':
        return { symbol: pc.red('✘'), text: 'Test failed' };
      default:
        return { symbol: pc.dim('?'), text: status };
    }
  }

  private async fetchReports(runs: XCUITestRunInfo[]): Promise<void> {
    const reportFormat = this.options.report;
    const outputDir = this.options.reportOutputDir;

    if (!reportFormat || !outputDir) {
      return;
    }

    if (!this.options.quiet) {
      logger.info(`Fetching ${reportFormat} report(s)...`);
    }

    for (const run of runs) {
      try {
        // Both endpoints return a JSON envelope ({ junit_report } /
        // { html_report }) keyed by the report format, matching the Maestro
        // per-run report endpoints.
        const reportKey =
          reportFormat === 'junit' ? 'junit_report' : 'html_report';
        const endpoint = `${this.URL}/${this.appId}/${run.id}/${reportKey}`;

        const response = await axios.get(endpoint, {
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

        const reportContent = response.data?.[reportKey];

        if (!reportContent) {
          logger.error(`No ${reportFormat} report found for run ${run.id}`);
          continue;
        }

        const extension = reportFormat === 'junit' ? 'xml' : 'html';
        const fileName = `xcuitest_report_${this.appId}_${run.id}.${extension}`;
        const filePath = path.join(outputDir, fileName);

        await fs.promises.writeFile(filePath, reportContent, 'utf-8');

        if (!this.options.quiet) {
          logger.info(`  Saved report: ${filePath}`);
        }
      } catch (error) {
        logger.error(
          `Failed to fetch report for run ${run.id}: ${error instanceof Error ? error.message : error}`,
        );
      }
    }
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

      this.socket.on('xcuitest_data', (data: string) => {
        this.handleXCUITestData(data);
      });

      this.socket.on('xcuitest_error', (data: string) => {
        this.handleXCUITestError(data);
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

  private handleXCUITestData(data: string): void {
    try {
      const message: XCUITestSocketMessage = JSON.parse(data);
      if (message.payload) {
        // Clear the spinner line before printing output
        this.spinner.clearLine();
        // Print the XCUITest output
        process.stdout.write(message.payload);
      }
    } catch {
      // Invalid JSON, ignore
    }
  }

  private handleXCUITestError(data: string): void {
    try {
      const message: XCUITestSocketMessage = JSON.parse(data);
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
