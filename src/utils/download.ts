import fs from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import axios from 'axios';
import TestingBotError from '../models/testingbot_error';

/** Give up on an attempt when no data has arrived for this long. */
const STALL_MS = 60_000;
const ATTEMPTS = 3;

export interface DownloadOptions {
  stallMs?: number;
  /** Wait before attempt n+1, multiplied by n. */
  retryDelayMs?: number;
}

/** One attempt. Streams to disk, so memory use doesn't grow with the file. */
async function attemptDownload(
  url: string,
  filePath: string,
  stallMs: number,
): Promise<void> {
  const controller = new AbortController();
  let stalled = false;
  // There is no limit on the total time: a long video on a slow connection is
  // fine as long as bytes keep coming.
  const timer = setTimeout(() => {
    stalled = true;
    controller.abort();
  }, stallMs);
  // Only a finished download gets the real name.
  const partial = `${filePath}.part`;
  try {
    const response = await axios.get<Readable>(url, {
      responseType: 'stream',
      signal: controller.signal,
    });
    await pipeline(
      response.data,
      async function* (source: AsyncIterable<Buffer>) {
        for await (const chunk of source) {
          timer.refresh();
          yield chunk;
        }
      },
      fs.createWriteStream(partial),
      { signal: controller.signal },
    );
    await fs.promises.rename(partial, filePath);
  } catch (error) {
    await fs.promises.rm(partial, { force: true }).catch(() => {});
    if (stalled) {
      throw new Error(`no data received for ${Math.round(stallMs / 1000)}s`, {
        cause: error,
      });
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function describe(error: unknown): string {
  if (axios.isAxiosError(error)) {
    if (error.response) {
      return `HTTP ${error.response.status}: ${error.response.statusText}`;
    }
    return error.code || error.message;
  }
  return error instanceof Error ? error.message : String(error);
}

/**
 * Downloads `url` to `filePath`, retrying network failures, stalls and 5xx
 * answers. Throws a TestingBotError, leaving no partial file behind.
 */
export async function downloadToFile(
  url: string,
  filePath: string,
  { stallMs = STALL_MS, retryDelayMs = 1000 }: DownloadOptions = {},
): Promise<void> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    try {
      return await attemptDownload(url, filePath, stallMs);
    } catch (error) {
      lastError = error;
      const response = axios.isAxiosError(error) ? error.response : undefined;
      // The body of an error answer is an unread stream holding its socket.
      (response?.data as Readable | undefined)?.destroy?.();
      const status = response?.status ?? 0;
      if (status >= 400 && status < 500) break;
      if (attempt < ATTEMPTS) {
        await new Promise((r) => setTimeout(r, retryDelayMs * attempt));
      }
    }
  }
  throw new TestingBotError(`Failed to download file: ${describe(lastError)}`, {
    cause: lastError,
  });
}
