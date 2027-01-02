import { maskEnv, SECRET_MASK } from '../../src/utils/secret_env';

describe('maskEnv', () => {
  it.each(['env', 'secretEnv', 'testEnv', 'appEnv'])(
    'masks every value of %s and keeps the names',
    (key) => {
      expect(
        maskEnv({ options: { [key]: { A: 'hunter2', B: '' }, other: 'kept' } }),
      ).toEqual({
        options: { [key]: { A: SECRET_MASK, B: SECRET_MASK }, other: 'kept' },
      });
    },
  );

  it('does not mutate its input', () => {
    const input = { secretEnv: { API_KEY: 's3cretValue123' } };
    maskEnv(input);
    expect(input.secretEnv.API_KEY).toBe('s3cretValue123');
  });

  it('walks arrays and nested objects', () => {
    expect(
      maskEnv({ runs: [{ id: 1, options: { env: { A: 'hunter2' } } }] }),
    ).toEqual({ runs: [{ id: 1, options: { env: { A: SECRET_MASK } } }] });
  });

  it('passes through primitives, null and non-object env values', () => {
    expect(maskEnv('text')).toBe('text');
    expect(maskEnv(null)).toBeNull();
    expect(maskEnv(undefined)).toBeUndefined();
    expect(maskEnv({ env: 'not-an-object' })).toEqual({ env: 'not-an-object' });
  });
});
