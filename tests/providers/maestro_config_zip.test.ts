import Maestro from '../../src/providers/maestro';
import MaestroOptions from '../../src/models/maestro_options';
import Credentials from '../../src/models/credentials';
import path from 'node:path';

// --config ci-config.yaml was zipped under its own name, so Maestro on the
// device ran it as a flow ("Config Field Required") and ignored its env and
// tags. It must land as config.yaml at the root of the flows.
describe('Maestro --config in the flows zip', () => {
  // Native absolute paths: on Windows path.resolve('/work') is D:\work, and the
  // code under test resolves paths, so POSIX literals would not compare equal.
  const work = (...parts: string[]) =>
    path.join(path.resolve('/work'), ...parts);
  const credentials = new Credentials('key', 'secret');
  const make = (configFile?: string) =>
    new Maestro(
      credentials,
      new MaestroOptions(
        'app.apk',
        work('flows'),
        'Pixel 8',
        configFile ? { configFile } : {},
      ),
    );

  it('names the custom config config.yaml, wherever it lives', () => {
    const maestro = make(work('ci-config.yaml'));
    expect(
      maestro['archiveNameFor'](work('ci-config.yaml'), work('flows')),
    ).toBe('config.yaml');
    expect(
      maestro['archiveNameFor'](work('flows', 'login.yaml'), work('flows')),
    ).toBe('login.yaml');
  });

  it('matches the config by resolved path', () => {
    const maestro = make('ci/../ci-config.yaml');
    expect(
      maestro['archiveNameFor'](path.resolve('ci-config.yaml'), '/x'),
    ).toBe('config.yaml');
  });

  it('keeps the archive root at the flows when the config lives outside them', () => {
    const maestro = make(work('ci-config.yaml'));
    const files = [
      work('flows', 'a.yaml'),
      work('flows', 'sub', 'b.yaml'),
      work('ci-config.yaml'),
    ];
    expect(maestro['zipBaseDirectory'](files)).toBe(work('flows'));
    expect(maestro['zipBaseDirectory'](files, work('flows'))).toBe(
      work('flows'),
    );
  });

  it('leaves other files and a plain config.yaml alone without --config', () => {
    const maestro = make();
    expect(
      maestro['archiveNameFor'](work('flows', 'config.yaml'), work('flows')),
    ).toBe('config.yaml');
    expect(
      maestro['archiveNameFor'](work('flows', 'sub', 'b.yaml'), work('flows')),
    ).toBe(path.join('sub', 'b.yaml'));
    expect(
      maestro['zipBaseDirectory']([
        work('flows', 'a.yaml'),
        work('flows', 'sub', 'b.yaml'),
      ]),
    ).toBe(work('flows'));
  });
});
