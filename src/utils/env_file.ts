import fs from 'node:fs';
import TestingBotError from '../models/testingbot_error';

/**
 * One `KEY=VALUE` entry in the usual .env syntax: an optional `export`, then a
 * quoted value (which may span lines) or the rest of the line up to ` #`.
 */
const ENTRY =
  /^[ \t]*(?:export[ \t]+)?([A-Za-z_][\w.-]*)[ \t]*=[ \t]*(?:"((?:\\[\s\S]|[^"\\])*)"|'([^']*)'|(?!["'])([^\n]*?))[ \t]*(?:(?<=[\s"'=])#[^\n]*)?(?:\n|$)/;
const BLANK = /^[ \t]*(?:#[^\n]*)?(?:\n|$)/;
const ESCAPES: Record<string, string> = { n: '\n', r: '\r', t: '\t' };

/** Parses .env text. Errors name the line but never quote it: it may be a secret. */
export function parseEnvFile(
  content: string,
  file: string,
): Record<string, string> {
  const text = content.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const result: Record<string, string> = {};
  let pos = 0;
  while (pos < text.length) {
    const rest = text.slice(pos);
    const blank = BLANK.exec(rest);
    if (blank) {
      pos += blank[0].length;
      continue;
    }
    const entry = ENTRY.exec(rest);
    if (!entry) {
      const line = text.slice(0, pos).split('\n').length;
      throw new TestingBotError(
        `${file}:${line}: expected KEY=VALUE, with any quotes closed.`,
      );
    }
    const [whole, key, double, single, plain] = entry;
    result[key] =
      double !== undefined
        ? double.replace(/\\([\s\S])/g, (match, c: string) =>
            c === '"' || c === '\\' ? c : (ESCAPES[c] ?? match),
          )
        : (single ?? plain);
    pos += whole.length;
  }
  return result;
}

/** Reads several files; a later file wins over an earlier one. */
export function readEnvFiles(files: string[] = []): Record<string, string> {
  const result: Record<string, string> = {};
  for (const file of files) {
    let content: string;
    try {
      content = fs.readFileSync(file, 'utf8');
    } catch (error) {
      throw new TestingBotError(
        `Cannot read env file ${file}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    Object.assign(result, parseEnvFile(content, file));
  }
  return result;
}
