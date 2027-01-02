import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseEnvFile, readEnvFiles } from '../../src/utils/env_file';

describe('parseEnvFile', () => {
  test.each([
    ['A=1', '1'],
    ['export A=1', '1'],
    ['  A = 1  ', '1'],
    ['A=', ''],
    ['A= # empty', ''],
    ['A=""', ''],
    ['A=a=b==', 'a=b=='],
    ['A=two words # comment', 'two words'],
    ['A=https://x.test/#/login', 'https://x.test/#/login'],
    ['A="with # hash" # comment', 'with # hash'],
    ["A='with # hash'", 'with # hash'],
    ['A="line\\nbreak \\"q\\" \\\\ \\d"', 'line\nbreak "q" \\ \\d'],
    ["A='raw\\n'", 'raw\\n'],
    ['A="first\nsecond"', 'first\nsecond'],
    ["A=it's", "it's"],
    ['\uFEFFA=1\r\n', '1'],
  ])('%j', (text, expected) => {
    expect(parseEnvFile(text, '.env')).toEqual({ A: expected });
  });

  test('skips comments and blank lines; the last value wins', () => {
    expect(
      parseEnvFile('# top\n\nA=1\n  # more\nB=2\n\nA=3\n', '.env'),
    ).toEqual({ A: '3', B: '2' });
  });

  test.each([
    ['A=1\nhunter2\n', 2],
    ['A=1\n\nB="hunter2\n', 3],
    ['=hunter2', 1],
    ['A="x" hunter2', 1],
  ])('%j is rejected without quoting the line', (text, line) => {
    let message = '';
    try {
      parseEnvFile(text, 'my.env');
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain(`my.env:${line}:`);
    expect(message).not.toContain('hunter2');
  });
});

describe('readEnvFiles', () => {
  test('later files win, and a missing file is an error', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'env-file-'));
    const a = path.join(dir, 'a.env');
    const b = path.join(dir, 'b.env');
    fs.writeFileSync(a, 'A=1\nB=1');
    fs.writeFileSync(b, 'B=2');
    expect(readEnvFiles([a, b])).toEqual({ A: '1', B: '2' });
    expect(readEnvFiles()).toEqual({});
    expect(() => readEnvFiles([path.join(dir, 'none')])).toThrow(
      /Cannot read env file/,
    );
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
