/**
 * Masking for environment variable values before anything is printed or logged.
 *
 * `--secret-env` values are stored encrypted by the API, but the request body
 * holds them in plain text. Values passed with `-e`, `--test-env` or
 * `--app-env` are often passwords too, and a dry run or debug log ends up in
 * CI logs, so no value is ever shown: only the names.
 */

export const SECRET_MASK = '***';

const MAX_DEPTH = 8;
const ENV_KEYS = new Set(['env', 'secretEnv', 'testEnv', 'appEnv']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

/**
 * Returns a deep copy of `value` in which every environment object (`env`,
 * `secretEnv`, `testEnv`, `appEnv`) has its values replaced by `***`.
 * Everything else is copied unchanged.
 *
 * Works on the run request bodies and on API responses that carry `options`.
 */
export function maskEnv<T>(value: T): T {
  return walk(value, 0) as T;
}

function walk(value: unknown, depth: number): unknown {
  if (depth > MAX_DEPTH) return value;
  if (Array.isArray(value)) return value.map((item) => walk(item, depth + 1));
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [
      key,
      ENV_KEYS.has(key) && isPlainObject(child)
        ? Object.fromEntries(Object.keys(child).map((k) => [k, SECRET_MASK]))
        : walk(child, depth + 1),
    ]),
  );
}
