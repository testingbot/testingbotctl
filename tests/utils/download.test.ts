import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { downloadToFile } from '../../src/utils/download';

describe('downloadToFile', () => {
  let dir: string;
  let target: string;
  let server: http.Server;
  let url: string;
  let requests: number;
  let handler: (res: http.ServerResponse, request: number) => void;

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'download-'));
    target = path.join(dir, 'video.mp4');
    requests = 0;
    server = http.createServer((_req, res) => handler(res, ++requests));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/video`;
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('saves the body unchanged', async () => {
    const body = Buffer.alloc(3 * 1024 * 1024, 'abc');
    handler = (res) => res.end(body);
    await downloadToFile(url, target);
    expect(fs.readFileSync(target).equals(body)).toBe(true);
    expect(fs.readdirSync(dir)).toEqual(['video.mp4']);
  });

  test('a slow download may take longer than the stall limit', async () => {
    handler = (res) => {
      let sent = 0;
      const timer = setInterval(() => {
        res.write('x');
        if (++sent === 12) {
          clearInterval(timer);
          res.end();
        }
      }, 50);
    };
    await downloadToFile(url, target, { stallMs: 400, retryDelayMs: 1 });
    expect(fs.readFileSync(target, 'utf8')).toBe('x'.repeat(12));
    expect(requests).toBe(1);
  });

  test('gives up when the transfer stalls, and leaves no partial file', async () => {
    handler = (res) => {
      res.write('x');
    };
    await expect(
      downloadToFile(url, target, { stallMs: 100, retryDelayMs: 1 }),
    ).rejects.toThrow(/Failed to download file: no data received/);
    expect(requests).toBe(3);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  test('retries a connection that breaks halfway', async () => {
    handler = (res, request) => {
      if (request > 1) return void res.end('complete');
      res.writeHead(200, { 'Content-Length': '8' });
      res.write('comp', () => res.destroy());
    };
    await downloadToFile(url, target, { retryDelayMs: 1 });
    expect(requests).toBe(2);
    expect(fs.readFileSync(target, 'utf8')).toBe('complete');
  });

  test.each([
    [404, 1],
    [503, 3],
  ])('HTTP %i takes %i attempt(s)', async (status, attempts) => {
    handler = (res) => {
      res.writeHead(status);
      res.end('nope');
    };
    await expect(
      downloadToFile(url, target, { retryDelayMs: 1 }),
    ).rejects.toThrow(`Failed to download file: HTTP ${status}`);
    expect(requests).toBe(attempts);
    expect(fs.readdirSync(dir)).toEqual([]);
  });
});
