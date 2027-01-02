import { checkFlow } from '../../src/utils/flow_check';

const check = (commands: string, version?: string) =>
  checkFlow(`appId: com.example\n---\n${commands}\n`, version).problems.map(
    (p) => `${p.severity} ${p.line}:${p.column} ${p.message}`,
  );

describe('checkFlow', () => {
  test.each([
    '- launchApp',
    '- launchApp:\n    appId: com.other\n    clearState: true',
    '- tapOn: Login',
    '- tapOn:\n    id: login\n    index: 1\n    below:\n      text: Title',
    '- swipe:\n    start: 50%, 50%\n    end: 50%, 10%',
    '- scrollUntilVisible:\n    element: Footer\n    direction: down',
    '- scrollUntilVisible:\n    element: Footer\n    direction: ${DIR}',
    '- runFlow:\n    when:\n      platform: iOS\n      visible:\n        text: Hi\n    commands:\n      - tapOn: Hi',
    '- repeat:\n    times: 3\n    commands:\n      - back',
    '- evalScript: ${output.x = 1}',
    '- tapOn: one\n- tapOn:\n    text: a\n    text: b',
  ])('accepts %j', (commands) => {
    expect(check(commands)).toEqual([]);
  });

  test.each([
    [
      '- tapOnn: x',
      'error 3:3 Unknown command "tapOnn". Did you mean "tapOn"?',
    ],
    [
      '- lanchApp',
      'error 3:3 Unknown command "lanchApp". Did you mean "launchApp"?',
    ],
    ['- tapOn', 'error 3:3 "tapOn" needs a value.'],
    [
      '- launchApp:',
      'error 3:3 "launchApp:" has no value. Remove the colon, or add a value.',
    ],
    [
      '- [a, b]',
      'error 3:3 A command is a name with its options, such as "tapOn: Submit", not a list.',
    ],
    [
      '- tapOn:\n    below:\n      txt: x',
      'error 5:7 Unknown property "txt". Did you mean "text"?',
    ],
    [
      '- tapOn: x\n  optional: true',
      'error 4:3 "optional" is not a command. If it belongs to "tapOn", indent it further.',
    ],
    [
      '- scrollUntilVisible:\n    direction: DOWN',
      'error 3:3 "scrollUntilVisible" needs "element".',
    ],
    [
      '- scrollUntilVisible:\n    element: x\n    direction: DWN',
      'error 5:16 "DWN" is not a valid value for "direction". Did you mean "DOWN"?',
    ],
    [
      '- repeat:\n    times: 2\n    commands:\n      - tpOn: x',
      'error 6:9 Unknown command "tpOn". Did you mean "tapOn"?',
    ],
  ])('reports %j', (commands, problem) => {
    expect(check(commands)).toEqual([problem]);
  });

  test('only warns where Maestro takes any value', () => {
    expect(check('- inputText:\n    txet: hi')).toEqual([
      'warning 4:5 Unknown "inputText" property "txet". Did you mean "text"?',
    ]);
  });

  test('lists every problem of a flow', () => {
    expect(check('- tapOnn: x\n- back\n- lanchApp')).toHaveLength(2);
  });

  test('only warns about what a newer Maestro may know', () => {
    expect(check('- holographicGesture: x')).toEqual([
      'warning 3:3 Unknown command "holographicGesture".',
    ]);
    expect(check('- tapOnn: x', '2.15.0')[0]).toMatch(/^warning/);
    expect(check('- tapOnn: x', '2.14.1')[0]).toMatch(/^error/);
    expect(check('- tapOnn: x', 'latest')[0]).toMatch(/^error/);
  });

  test('reports invalid YAML with its position', () => {
    expect(check('- tapOn: "x\n- back')[0]).toMatch(/^error \d+:\d+ Invalid/);
  });

  test('warns when Maestro would drop the rest of the commands', () => {
    expect(check('  - launchApp\n- back')).toEqual([
      expect.stringMatching(/^warning 4:1 Maestro ignores the commands/),
    ]);
  });

  test.each([
    ['', /empty/],
    ['- launchApp', /no config section/],
    ['name: x\n---\n- back', /needs "appId"/],
    ['appId:\n---\n- back', /needs "appId"/],
    ['appId: x', /no list of commands/],
    ['appId: x\n---\nappId: y', /no list of commands/],
  ])('reports the structure of %j', (text, message) => {
    expect(checkFlow(text).problems[0].message).toMatch(message);
  });

  test('checks the hooks and returns the flows it runs', () => {
    const { problems, flowReferences } = checkFlow(
      'url: https://example.com\nonFlowStart:\n  - runFlow: a.yaml\n  - bck\n---\n- runFlow:\n    file: b.yaml\n- runFlow: ${F}\n- retry:\n    file: c.yaml\n',
    );
    expect(problems).toHaveLength(1);
    expect(flowReferences).toEqual(['a.yaml', 'b.yaml', 'c.yaml']);
  });
});
