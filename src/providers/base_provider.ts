import Credentials from '../models/credentials';
import axios from 'axios';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import TestingBotError from '../models/testingbot_error';
import utils from '../utils';
import Upload from '../upload';
import platform from '../utils/platform';
import logger from '../logger';
import Spinner from '../ui/spinner';
import { keyControlsAvailable, keyHint, startKeyControls } from '../ui/keys';
import { linkUrl, setProgress } from '../ui/terminal';
import { openUrl } from '../utils/open_url';
import {
  downloadAndRunAsync,
  killAsync,
  type TunnelInstance,
} from 'testingbot-tunnel-launcher';
import {
  handleAxiosError,
  isNetworkError,
  isRetryableError,
} from '../utils/error-helpers';
import {
  checkInternetConnectivity,
  formatConnectivityResults,
} from '../utils/connectivity';
import { checkApps } from '../utils/app_check';
import { activeProxyFor, redactProxy } from '../utils/proxy';
import { POLLING } from '../config/constants';
import type {
  JsonOutput,
  JsonRunResult,
  RunOutcome,
} from '../utils/json_output';

/**
 * Common interface for run information shared by all providers
 */
export interface BaseRunInfo {
  id: number;
  status: 'WAITING' | 'READY' | 'DONE' | 'FAILED';
  capabilities: {
    deviceName: string;
    platformName: string;
    version?: string;
  };
  success: number;
  report?: string;
}

/**
 * Result of a provider's run(). `outcome` tells the CLI whether a `success`
 * of false means the tests failed (exit 2) or the command itself failed
 * (exit 1); `success` alone cannot distinguish the two.
 */
export interface ProviderResult<TRun> {
  success: boolean;
  outcome: RunOutcome;
  runs: TRun[];
  /** Message of the error that ended the command, when outcome is `error`. */
  error?: string;
}

/** The subset of run info needed to render a run as JSON. */
export interface JsonRunSource {
  id: number;
  status: string;
  capabilities: {
    deviceName: string;
    platformName: string;
    version?: string;
  };
  success: number | boolean;
  report?: string;
}

/**
 * Common interface for provider options
 */
export interface BaseProviderOptions {
  quiet?: boolean;
  /** --timeout, in minutes. */
  timeout?: number;
  failFast?: boolean;
  reportOutputDir?: string;
  dryRun?: boolean;
  tunnel?: boolean;
  tunnelIdentifier?: string;
}

/**
 * Abstract base class for test providers (Espresso, XCUITest, Maestro)
 * Contains common functionality shared across all providers.
 */
export default abstract class BaseProvider<
  TOptions extends BaseProviderOptions,
> {
  protected readonly MIN_POLL_INTERVAL_MS: number = POLLING.MIN_INTERVAL_MS;
  protected readonly MAX_POLL_INTERVAL_MS: number = POLLING.MAX_INTERVAL_MS;
  protected readonly POLL_BACKOFF_MULTIPLIER: number =
    POLLING.BACKOFF_MULTIPLIER;
  protected readonly MAX_POLL_DURATION_MS: number = POLLING.MAX_DURATION_MS;

  /**
   * Whether a run/flow `success` field reported by the API indicates success.
   * The API is inconsistent about the representation: some endpoints return a
   * boolean (`true`/`false`) and others a number (`1`/`0`). A strict
   * `success === 1` check silently treats a passing run reported as `true` as a
   * failure, which is why a test that passes on TestingBot was shown as failed
   * by the CLI. Accept both representations.
   */
  protected isRunSuccessful(success: number | boolean | undefined): boolean {
    return success === 1 || success === true;
  }

  /**
   * Returns the next polling interval based on whether the status payload
   * changed since the last poll. Resets to the minimum on change; otherwise
   * multiplies the current interval by the backoff factor up to the maximum.
   */
  protected computeNextPollInterval(
    currentIntervalMs: number,
    changed: boolean,
  ): number {
    if (changed) {
      return this.MIN_POLL_INTERVAL_MS;
    }
    return Math.min(
      Math.round(currentIntervalMs * this.POLL_BACKOFF_MULTIPLIER),
      this.MAX_POLL_INTERVAL_MS,
    );
  }

  /** Identifier used in the `provider` field of --json output. */
  protected abstract readonly jsonProvider: JsonOutput['provider'];

  /**
   * Dashboard URL for the current project, or for one of its runs. Every
   * provider's project lives at /members/<provider>/<id> on testingbot.com.
   */
  public dashboardUrl(runId?: number): string | undefined {
    if (!this.appId) return undefined;
    const base = `https://testingbot.com/members/${this.jsonProvider}/${this.appId}`;
    return runId == null ? base : `${base}/runs/${runId}`;
  }

  /**
   * Renders one run as it appears in --json output. Subclasses extend the
   * base shape (e.g. Maestro adds per-flow rows).
   */
  protected runToJson(run: JsonRunSource): JsonRunResult {
    return {
      id: run.id,
      status: run.status,
      passed: this.isRunSuccessful(run.success),
      device: {
        name: run.capabilities.deviceName,
        platform: run.capabilities.platformName,
        ...(run.capabilities.version && { version: run.capabilities.version }),
      },
      ...(this.dashboardUrl(run.id) && { url: this.dashboardUrl(run.id) }),
      ...(run.report && { report: run.report }),
    };
  }

  /**
   * Builds the machine-readable document emitted by --json / --json-file.
   * Safe to call for every outcome, including errors raised before an app id
   * was assigned.
   */
  public toJsonOutput(result: ProviderResult<JsonRunSource>): JsonOutput {
    return {
      provider: this.jsonProvider,
      outcome: result.outcome,
      success: result.success,
      ...(this.appId && { appId: this.appId }),
      ...(this.dashboardUrl() && { url: this.dashboardUrl() }),
      ...(result.error && { error: result.error }),
      runs: result.runs.map((run) => this.runToJson(run)),
    };
  }

  protected credentials: Credentials;
  protected options: TOptions;
  protected upload: Upload;
  protected spinner: Spinner = new Spinner();

  protected appId: number | undefined = undefined;
  /**
   * Runs replaced by a --retry attempt. The project status keeps returning
   * them, so pass status.runs through currentRuns() before judging it.
   */
  protected supersededRunIds = new Set<number>();
  protected activeRunIds: number[] = [];
  /** --fail-fast cancelled the remaining runs; no more retries start. */
  protected failFastStopped = false;
  /** When waiting for results gives up; set once, shared by --retry rounds. */
  private waitDeadline: number | undefined;
  protected isShuttingDown = false;
  protected signalHandler: (() => void) | null = null;
  private tunnelInstance: TunnelInstance | null = null;

  /**
   * The base URL for the provider's API endpoint
   */
  protected abstract readonly URL: string;

  public constructor(credentials: Credentials, options: TOptions) {
    this.credentials = credentials;
    this.options = options;
    this.upload = new Upload();
  }

  /** The runs that count: every run not replaced by a --retry attempt. */
  protected currentRuns<T extends { id: number }>(runs: T[]): T[] {
    return runs.filter((run) => !this.supersededRunIds.has(run.id));
  }

  /** How long the CLI waits for results: --timeout, or 60 minutes. */
  protected get waitLimitMs(): number {
    return this.options.timeout
      ? this.options.timeout * 60 * 1000
      : this.MAX_POLL_DURATION_MS;
  }

  /**
   * Starts the --timeout clock on the first call. Later calls (a --retry
   * round) keep the original deadline, so retries cannot extend the wait.
   */
  protected startWaitClock(): void {
    this.waitDeadline ??= Date.now() + this.waitLimitMs;
  }

  protected waitTimedOut(): boolean {
    return this.waitDeadline !== undefined && Date.now() >= this.waitDeadline;
  }

  /**
   * The wait reached its deadline: stop the runs still queued or running so
   * they do not keep using minutes, and return the message for the result.
   */
  protected async stopTimedOutRuns(): Promise<string> {
    const minutes = Math.round(this.waitLimitMs / 60000);
    const stopping = this.activeRunIds.length;
    this.spinner.stop();
    this.stopAnimations();
    logger.error(
      `Timed out after ${minutes} minute(s) waiting for results` +
        (stopping > 0 ? `, stopping ${stopping} unfinished run(s)` : ''),
    );
    await this.stopActiveRuns();
    this.activeRunIds = [];
    return `Timed out after ${minutes} minute(s)`;
  }

  /**
   * --fail-fast: a test failed for good, so cancel every run still queued or
   * running. The caller keeps polling until they settle, so the summary,
   * reports and artifacts cover what did run.
   */
  protected async stopAfterFailure(what: string): Promise<void> {
    this.failFastStopped = true;
    const stopping = this.activeRunIds.length;
    this.spinner.stop();
    this.clearLine();
    logger.error(
      `${what} failed` +
        (stopping > 0
          ? `; --fail-fast is stopping ${stopping} unfinished run(s)`
          : '; --fail-fast'),
    );
    await this.stopActiveRuns();
  }

  protected get failFastError(): string {
    return 'Stopped after the first failure (--fail-fast)';
  }

  /** Whether a run status is still queued or running. */
  protected isRunBusy(status: string): boolean {
    return status === 'WAITING' || status === 'READY';
  }

  /**
   * Ensures an output directory exists, creating it if necessary.
   */
  protected async ensureOutputDirectory(dirPath: string): Promise<void> {
    try {
      const stat = await fs.promises.stat(dirPath);
      if (!stat.isDirectory()) {
        throw new TestingBotError(
          `Report output path exists but is not a directory: ${dirPath}`,
        );
      }
    } catch (error) {
      if (
        error instanceof Error &&
        'code' in error &&
        error.code === 'ENOENT'
      ) {
        try {
          await fs.promises.mkdir(dirPath, { recursive: true });
        } catch (mkdirError) {
          throw new TestingBotError(
            `Failed to create report output directory: ${dirPath}`,
            { cause: mkdirError },
          );
        }
      } else if (error instanceof TestingBotError) {
        throw error;
      } else {
        throw new TestingBotError(
          `Failed to access report output directory: ${dirPath}`,
          { cause: error },
        );
      }
    }
  }

  /**
   * Sets up signal handlers for graceful shutdown (SIGINT, SIGTERM)
   */
  protected setupSignalHandlers(): void {
    this.signalHandler = () => {
      this.handleShutdown();
    };

    platform.setupSignalHandlers(this.signalHandler);
    this.startLiveKeys();
  }

  private stopKeys: (() => void) | null = null;

  /**
   * o / d / Ctrl-C while waiting for results (interactive terminals only).
   * Detaching is not offered with --tunnel: the tunnel lives in this process.
   */
  private startLiveKeys(): void {
    if (this.options.quiet || !keyControlsAvailable()) return;
    const url = this.dashboardUrl();
    const actions = {
      ...(url && { open: () => void openUrl(url) }),
      ...(!this.options.tunnel && { detach: () => this.detach() }),
      interrupt: () => this.signalHandler?.(),
    };
    this.pendingKeyHint = keyHint(actions, 'stop the runs');
    this.stopKeys = startKeyControls(actions);
  }

  private pendingKeyHint: string | null = null;

  /**
   * Prints the key hint once, right under the run's dashboard links (which
   * is what `o` opens). Providers call it after printing those links.
   */
  protected printKeyHint(): void {
    if (!this.pendingKeyHint) return;
    console.log(this.pendingKeyHint);
    this.pendingKeyHint = null;
  }

  private stopLiveKeys(): void {
    this.stopKeys?.();
    this.stopKeys = null;
  }

  /**
   * `d`: stop watching and exit, leaving the runs going on TestingBot (like
   * --async). Reports and artifacts are not downloaded.
   */
  protected detach(): void {
    this.stopLiveKeys();
    this.removeSignalHandlers();
    this.spinner.stop();
    this.stopAnimations();
    this.clearLine();
    const follow = this.followCommand();
    console.log();
    logger.info(
      `Detached. The runs keep going on TestingBot${follow ? `: ${follow}` : '.'}`,
    );
    const url = this.dashboardUrl();
    if (url) logger.info(`Dashboard: ${linkUrl(url)}`);
    process.exit(0);
  }

  /**
   * Tab / taskbar progress (OSC 9;4) where the terminal shows it: the share of
   * finished tests, or an indeterminate bar while nothing is countable yet.
   * Turns red once something failed. Cleared when the process exits.
   */
  protected showProgress(done: number, total: number, failed = 0): void {
    if (this.options.quiet) return;
    if (total <= 0) {
      setProgress('indeterminate');
      return;
    }
    setProgress(failed > 0 ? 'error' : 'normal', (done / total) * 100);
  }

  /** How to pick up a detached run again, when the CLI can. */
  protected followCommand(): string | undefined {
    return undefined;
  }

  /**
   * Removes signal handlers
   */
  protected removeSignalHandlers(): void {
    this.stopLiveKeys();
    if (this.signalHandler) {
      platform.removeSignalHandlers(this.signalHandler);
      this.signalHandler = null;
    }
  }

  /**
   * Override hook for subclasses to stop any extra animation loops (e.g.
   * Maestro's flow-table timer) during shutdown. Default is a no-op.
   */
  protected stopAnimations(): void {}

  /**
   * Handles graceful shutdown when interrupt signal is received
   */
  protected handleShutdown(): void {
    if (this.isShuttingDown) {
      logger.warn('Force exiting...');
      process.exit(1);
    }

    this.isShuttingDown = true;
    this.stopLiveKeys();
    this.spinner.stop();
    this.stopAnimations();
    this.clearLine();
    logger.info('Received interrupt signal, stopping test runs...');

    this.stopActiveRuns()
      .then(() => this.stopTunnel())
      .then(() => {
        logger.info('All test runs have been stopped.');
        process.exit(1);
      })
      .catch((error) => {
        logger.error(
          `Failed to stop some test runs: ${error instanceof Error ? error.message : error}`,
        );
        process.exit(1);
      });
  }

  /**
   * Starts a TestingBot tunnel if the --tunnel option is enabled.
   */
  protected async startTunnel(): Promise<void> {
    if (!this.options.tunnel) return;

    if (!this.options.quiet) {
      logger.info('Starting TestingBot tunnel...');
    }

    const tunnelOptions: {
      apiKey: string;
      apiSecret: string;
      tunnelIdentifier?: string;
      proxy?: string;
      'proxy-userpwd'?: string;
    } = {
      apiKey: this.credentials.userName,
      apiSecret: this.credentials.accessKey,
    };

    if (this.options.tunnelIdentifier) {
      tunnelOptions.tunnelIdentifier = this.options.tunnelIdentifier;
    }

    // The tunnel is a separate (Java) process: hand it the proxy itself.
    const proxy = activeProxyFor('https://api.testingbot.com');
    if (proxy) {
      const url = new URL(proxy);
      tunnelOptions.proxy = `${url.hostname}:${url.port || (url.protocol === 'https:' ? '443' : '80')}`;
      if (url.username) {
        tunnelOptions['proxy-userpwd'] =
          `${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`;
      }
    }

    this.tunnelInstance = await downloadAndRunAsync(tunnelOptions);

    if (!this.options.quiet) {
      logger.info('TestingBot tunnel is running.');
    }
  }

  /**
   * Stops the TestingBot tunnel if one is running.
   */
  protected async stopTunnel(): Promise<void> {
    if (!this.tunnelInstance) return;

    if (!this.options.quiet) {
      logger.info('Stopping TestingBot tunnel...');
    }

    try {
      await killAsync();
      this.tunnelInstance = null;
      if (!this.options.quiet) {
        logger.info('TestingBot tunnel stopped.');
      }
    } catch (error) {
      logger.error(
        `Failed to stop tunnel: ${error instanceof Error ? error.message : error}`,
      );
      this.tunnelInstance = null;
    }
  }

  /**
   * Stops all active test runs
   */
  protected async stopActiveRuns(): Promise<void> {
    if (!this.appId || this.activeRunIds.length === 0) {
      return;
    }

    const stopPromises = this.activeRunIds.map((runId) =>
      this.stopRun(runId).catch((error) => {
        logger.error(
          `Failed to stop run ${runId}: ${error instanceof Error ? error.message : error}`,
        );
      }),
    );

    await Promise.all(stopPromises);
  }

  /**
   * Stops a specific test run
   */
  protected async stopRun(runId: number): Promise<void> {
    if (!this.appId) {
      return;
    }

    try {
      await axios.post(
        `${this.URL}/${this.appId}/${runId}/stop`,
        {},
        {
          headers: {
            'User-Agent': utils.getUserAgent(),
          },
          auth: {
            username: this.credentials.userName,
            password: this.credentials.accessKey,
          },
        },
      );

      if (!this.options.quiet) {
        logger.info(`Stopped run ${runId}`);
      }
    } catch {
      // Ignore errors when stopping runs (may already be stopped)
    }
  }

  /**
   * Clears the current line in the terminal
   */
  protected clearLine(): void {
    platform.clearLine();
  }

  /**
   * Sleeps for the specified number of milliseconds
   */
  protected sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * Maximum number of retries for transient errors
   */
  protected readonly MAX_RETRIES = 3;

  /**
   * Base delay for exponential backoff (in milliseconds)
   */
  protected readonly BASE_RETRY_DELAY_MS = 2000;

  /**
   * Executes an async operation with automatic retry for transient errors.
   * Uses exponential backoff between retries.
   *
   * @param operation - Description of the operation (for logging)
   * @param fn - Async function to execute
   * @returns The result of the function
   * @throws The last error if all retries fail
   */
  protected async withRetry<T>(
    operation: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    let lastError: unknown;

    for (let attempt = 0; attempt <= this.MAX_RETRIES; attempt++) {
      try {
        return await fn();
      } catch (error) {
        lastError = error;

        // Check if this is a retryable error
        const isRetryable =
          axios.isAxiosError(error) && isRetryableError(error);

        // Don't retry non-retryable errors or on the last attempt
        if (!isRetryable || attempt === this.MAX_RETRIES) {
          break;
        }

        // Calculate delay with exponential backoff: 2s, 4s, 8s
        const delay = this.BASE_RETRY_DELAY_MS * Math.pow(2, attempt);

        if (!this.options.quiet) {
          const statusCode = axios.isAxiosError(error)
            ? error.response?.status
            : undefined;
          logger.warn(
            `${operation} failed${statusCode ? ` (HTTP ${statusCode})` : ''}, retrying in ${delay / 1000}s... (attempt ${attempt + 1}/${this.MAX_RETRIES})`,
          );
        }

        await this.sleep(delay);
      }
    }

    // All retries failed, throw the error
    throw lastError;
  }

  /** Runs this process has started on the current project. */
  protected runsStarted = 0;

  /**
   * Starts runs without ever starting them twice. When the start request gets
   * no usable answer (connection dropped, timed out, or a 502/503/504 from a
   * proxy) the runs may or may not exist. Before sending it again, ask the API
   * how many runs the project has: more than this process started means the
   * request went through and the run carries on with them. Every attempt
   * sends the same Idempotency-Key, so a server that knows it returns the
   * original answer instead of starting more runs.
   *
   * Returns the start response, or undefined when the runs were found on the
   * project instead (the response itself is lost).
   */
  protected async startRunsOnce<T>(
    operation: string,
    newRuns: number,
    start: (headers: Record<string, string>) => Promise<T>,
    countRuns: () => Promise<number>,
  ): Promise<T | undefined> {
    const headers = { 'Idempotency-Key': randomUUID() };
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await start(headers);
        this.runsStarted += newRuns;
        return response;
      } catch (error) {
        if (!isLostResponse(error) || attempt === this.MAX_RETRIES) throw error;
        const delay = this.BASE_RETRY_DELAY_MS * Math.pow(2, attempt);
        if (!this.options.quiet) {
          logger.warn(
            `${operation}: no answer from TestingBot (${describeLostResponse(error)}). Checking in ${delay / 1000}s whether the runs started...`,
          );
        }
        await this.sleep(delay);
        let count: number | undefined;
        try {
          count = await countRuns();
        } catch {
          // Unknown: sending again is still safe for a server that honours
          // the Idempotency-Key.
        }
        if (count !== undefined && count >= this.runsStarted + newRuns) {
          this.runsStarted = count;
          if (!this.options.quiet) {
            logger.info('The runs did start; following them.');
          }
          return undefined;
        }
        if (!this.options.quiet) {
          logger.info(
            `The runs did not start; trying again (attempt ${attempt + 2}/${this.MAX_RETRIES + 1}).`,
          );
        }
      }
    }
  }

  /**
   * Extracts an error message from various error types.
   * For Axios errors, uses enhanced error handling with diagnostics.
   */
  protected extractErrorMessage(cause: unknown): string | null {
    if (typeof cause === 'string') {
      return cause;
    }

    if (Array.isArray(cause)) {
      return cause.join('\n');
    }

    if (cause && typeof cause === 'object') {
      // Use enhanced error handling for real Axios errors
      if (axios.isAxiosError(cause)) {
        const enhanced = handleAxiosError(cause, 'Request failed');
        return enhanced.message;
      }

      // Handle error-like objects with response property (for backwards compatibility)
      const axiosLikeError = cause as {
        response?: {
          status?: number;
          data?: { error?: string; errors?: string[]; message?: string };
        };
        message?: string;
      };

      // Check for 429 status code (credits depleted)
      if (axiosLikeError.response?.status === 429) {
        return 'Your TestingBot credits are depleted. Please upgrade your plan at https://testingbot.com/pricing';
      }

      // Extract error message from response data
      if (axiosLikeError.response?.data?.errors) {
        return axiosLikeError.response.data.errors.join('\n');
      }
      if (axiosLikeError.response?.data?.error) {
        return axiosLikeError.response.data.error;
      }
      if (axiosLikeError.response?.data?.message) {
        return axiosLikeError.response.data.message;
      }

      if (cause instanceof Error) {
        return cause.message;
      }

      const obj = cause as {
        errors?: string[];
        error?: string;
        message?: string;
      };
      if (obj.errors) {
        return obj.errors.join('\n');
      }
      if (obj.error) {
        return obj.error;
      }
      if (obj.message) {
        return obj.message;
      }
    }

    return null;
  }

  /**
   * Checks internet connectivity and logs diagnostic information.
   * Useful when network errors occur to help users troubleshoot.
   */
  protected async checkAndReportConnectivity(): Promise<boolean> {
    const proxy = activeProxyFor('https://api.testingbot.com');
    if (proxy) {
      logger.info(
        `Requests go through the proxy ${redactProxy(proxy)}: check that it is reachable and allows *.testingbot.com.`,
      );
      return true;
    }
    logger.info('Checking internet connectivity...');
    const result = await checkInternetConnectivity();
    logger.info(formatConnectivityResults(result));
    return result.connected;
  }

  /**
   * Performs a quick connectivity check before starting operations.
   * Throws an error with diagnostics if no connection is available.
   */
  protected async ensureConnectivity(): Promise<void> {
    // The check asks third-party sites directly; behind a proxy that says
    // nothing about reaching TestingBot, so let the first request tell.
    if (activeProxyFor('https://api.testingbot.com')) return;
    const result = await checkInternetConnectivity();
    if (!result.connected) {
      logger.error('No internet connection detected.');
      logger.error(formatConnectivityResults(result));
      throw new TestingBotError(
        'No internet connection. Please check your network and try again.',
      );
    }
  }

  /**
   * Handles errors with enhanced diagnostics.
   * For network errors, performs connectivity check.
   */
  protected async handleErrorWithDiagnostics(
    error: unknown,
    operation: string,
  ): Promise<TestingBotError> {
    if (axios.isAxiosError(error)) {
      // For network errors, check connectivity
      if (isNetworkError(error)) {
        await this.checkAndReportConnectivity();
      }
      return handleAxiosError(error, operation);
    }

    if (error instanceof TestingBotError) {
      return error;
    }

    return new TestingBotError(
      `${operation}: ${error instanceof Error ? error.message : 'Unknown error'}`,
      { cause: error instanceof Error ? error : undefined },
    );
  }

  /**
   * Formats elapsed time in human-readable format
   */
  protected formatElapsedTime(seconds: number): string {
    if (seconds < 60) {
      return `${seconds}s`;
    }

    const minutes = Math.floor(seconds / 60);
    const remainingSeconds = seconds % 60;
    return `${minutes}m ${remainingSeconds}s`;
  }

  /** Refuses apps that cannot run on the requested devices; see checkApps. */
  protected checkAppsFor(
    files: Array<string | undefined>,
    targets: Parameters<typeof checkApps>[1],
  ): void {
    const local = files.filter((file): file is string => Boolean(file));
    for (const warning of checkApps(local, targets)) logger.warn(warning);
  }

  /**
   * Prints dry-run summary showing what would be sent to the API.
   */
  protected printDryRunSummary(sections: {
    provider: string;
    apiUrl: string;
    uploads: { label: string; filePath: string; endpoint: string }[];
    runPayload: Record<string, unknown>;
  }): void {
    logger.info(`[DRY RUN] ${sections.provider}`);
    logger.info('');
    logger.info('Files to upload:');
    for (const upload of sections.uploads) {
      logger.info(`  ${upload.label}: ${upload.filePath}`);
      logger.info(`    -> POST ${upload.endpoint}`);
    }
    logger.info('');
    logger.info('Test run payload:');
    logger.info(`  POST ${sections.apiUrl}/<appId>/run`);
    logger.info(JSON.stringify(sections.runPayload, null, 2));
    logger.info('');
    logger.info('No HTTP requests were made.');
  }
}

/**
 * The request may or may not have reached the API: no response at all, or a
 * gateway error from a proxy in between. A 500 is an answer (the API failed
 * and created nothing), as are 4xx errors.
 */
function isLostResponse(error: unknown): boolean {
  if (!axios.isAxiosError(error)) return false;
  if (!error.response) return Boolean(error.code);
  return [408, 502, 503, 504].includes(error.response.status);
}

function describeLostResponse(error: unknown): string {
  if (!axios.isAxiosError(error)) return 'unknown error';
  return error.response ? `HTTP ${error.response.status}` : String(error.code);
}
