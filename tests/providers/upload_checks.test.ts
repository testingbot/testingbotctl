import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import axios from 'axios';
import Credentials from '../../src/models/credentials';
import MaestroOptions from '../../src/models/maestro_options';
import XCUITestOptions from '../../src/models/xcuitest_options';
import Maestro from '../../src/providers/maestro';
import XCUITest from '../../src/providers/xcuitest';

// Against real files: the checks that run before anything is uploaded.
describe('checks before uploading', () => {
  const credentials = new Credentials('key', 'secret');
  let dir: string;
  let app: string;
  let flow: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upload-checks-'));
    app = path.join(dir, 'My.app');
    fs.mkdirSync(app);
    build('iPhoneSimulator');
    flow = path.join(dir, 'flow.yaml');
    fs.writeFileSync(flow, 'appId: com.example\n---\n- launchApp\n');
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(axios, 'post').mockRejectedValue(new Error('uploaded'));
  });
  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const build = (platform: string) =>
    fs.writeFileSync(
      path.join(app, 'Info.plist'),
      `<array><string>${platform}</string></array>`,
    );
  function maestro(options: object) {
    const m = new Maestro(
      credentials,
      new MaestroOptions(app, [flow], 'iPhone 16', {
        platformName: 'iOS',
        quiet: true,
        ...options,
      }),
    );
    m['ensureConnectivity'] = jest.fn().mockResolvedValue(undefined);
    return m;
  }

  test('maestro refuses a device build on a simulator', async () => {
    expect((await maestro({ dryRun: true }).run()).outcome).toBe('dry-run');
    build('iPhoneOS');
    await expect(maestro({ dryRun: true }).run()).rejects.toThrow(
      /built for real iOS devices/,
    );
    const result = await maestro({}).run();
    expect(result.error).toMatch(/built for real iOS devices/);
    expect(axios.post).not.toHaveBeenCalled();
  });

  test('maestro lists the mistakes in all flows that run', async () => {
    fs.writeFileSync(
      flow,
      'appId: com.example\n---\n- lanchApp\n- runFlow: sub/login.yaml\n- runFlow: gone.yaml\n',
    );
    fs.mkdirSync(path.join(dir, 'sub'));
    // Refers back to the flow that runs it, which must not loop.
    fs.writeFileSync(
      path.join(dir, 'sub/login.yaml'),
      'appId: com.example\n---\n- tapOnn: Login\n- runFlow: ../flow.yaml\n',
    );
    const problems =
      /Found 2 problems[^]*flow\.yaml:3:3 Unknown command "lanchApp"[^]*login\.yaml:3:3 Unknown command "tapOnn"/;
    await expect(maestro({ dryRun: true }).run()).rejects.toThrow(problems);
    expect((await maestro({}).run()).error).toMatch(problems);
    expect(axios.post).not.toHaveBeenCalled();

    process.env.TESTINGBOT_SKIP_FLOW_CHECK = '1';
    try {
      expect((await maestro({ dryRun: true }).run()).outcome).toBe('dry-run');
    } finally {
      delete process.env.TESTINGBOT_SKIP_FLOW_CHECK;
    }
  });

  test('xcuitest checks the build only with --real-device', async () => {
    const run = (realDevice: boolean) =>
      new XCUITest(
        credentials,
        new XCUITestOptions(app, app, 'iPhone 16', {
          realDevice,
          dryRun: true,
        }),
      ).run();
    await expect(run(true)).rejects.toThrow(/built for the iOS simulator/);
    build('iPhoneOS');
    expect((await run(true)).outcome).toBe('dry-run');
    expect((await run(false)).outcome).toBe('dry-run');
  });
});
