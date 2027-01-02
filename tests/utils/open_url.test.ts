import { execFile } from 'node:child_process';
import { openUrl } from '../../src/utils/open_url';

jest.mock('node:child_process', () => ({ execFile: jest.fn() }));

const mockExecFile = execFile as unknown as jest.Mock;

describe('openUrl', () => {
  const original = process.platform;
  const setPlatform = (value: string) =>
    Object.defineProperty(process, 'platform', { value });

  beforeEach(() => {
    mockExecFile.mockReset();
    mockExecFile.mockImplementation((_file, _args, done) => done(null));
  });
  afterEach(() => setPlatform(original));

  const url = 'https://example.com/?a=1&b=2|calc';

  test.each([
    ['darwin', 'open', [url]],
    ['linux', 'xdg-open', [url]],
    ['win32', 'rundll32', ['url.dll,FileProtocolHandler', url]],
  ])(
    'on %s passes the URL unchanged, without a shell',
    async (os, cmd, args) => {
      setPlatform(os);
      expect(await openUrl(url)).toBe(true);
      expect(mockExecFile).toHaveBeenCalledTimes(1);
      expect(mockExecFile.mock.calls[0].slice(0, 2)).toEqual([cmd, args]);
    },
  );

  test('only opens http(s) URLs', async () => {
    expect(await openUrl('file:///etc/passwd')).toBe(false);
    expect(mockExecFile).not.toHaveBeenCalled();
  });

  test('resolves false when there is no opener', async () => {
    mockExecFile.mockImplementation((_file, _args, done) =>
      done(new Error('ENOENT')),
    );
    expect(await openUrl(url)).toBe(false);
  });
});
