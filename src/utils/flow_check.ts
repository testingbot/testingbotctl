import {
  isAlias,
  isMap,
  isScalar,
  isSeq,
  LineCounter,
  parseAllDocuments,
  type Node,
  type Pair,
  type YAMLMap,
} from 'yaml';
import { closest } from '../config/project_config';
import schema from './maestro_flow_schema.json';

/**
 * Finds the mistakes in a Maestro flow that make Maestro refuse the file, so
 * they show up before anything is uploaded. The commands and arguments come
 * from Maestro's own parser (see scripts/update-maestro-schema.sh).
 *
 * It deliberately reports less than Maestro does, never more: anything that a
 * newer Maestro than the bundled schema might accept is a warning.
 */

export interface FlowProblem {
  line: number;
  column: number;
  message: string;
  severity: 'error' | 'warning';
}

export interface FlowCheck {
  problems: FlowProblem[];
  /** Flow files run with runFlow or retry, as written in the flow. */
  flowReferences: string[];
}

interface Argument {
  name: string;
  kind: string;
  required: boolean;
  aliases?: string[];
  values?: string[];
}

interface Command {
  name: string;
  selector: boolean;
  bareString: boolean;
  shorthand?: { kind: string; values?: string[] };
  arguments: Argument[];
  variants: Array<{ name: string; arguments: Argument[] }>;
  requiredOneOf?: { names: string[]; exclusive: boolean };
}

/** The release maestro_flow_schema.json was made from. */
const MAESTRO_VERSION = '2.14.0';

const COMMANDS = new Map(
  (schema.commands as Command[]).map((command) => [command.name, command]),
);
const COMMON = schema.commonArguments as Argument[];
const SELECTOR = schema.selectorArguments as Argument[];

const names = (args: Argument[]) =>
  args.flatMap((arg) => [arg.name, ...(arg.aliases ?? [])]);

/** `${...}` is filled in at run time, so its value can't be judged. */
const isDynamic = (value: unknown) => String(value).includes('${');

class Checker {
  readonly problems: FlowProblem[] = [];
  readonly flowReferences: string[] = [];

  constructor(
    private readonly lines: LineCounter,
    private readonly newerMaestro: boolean,
  ) {}

  add(
    offset: number,
    message: string,
    severity: FlowProblem['severity'] = 'error',
  ): void {
    const { line, col } = this.lines.linePos(offset);
    this.problems.push({ line, column: col, message, severity });
  }

  private at(node: unknown, fallback = 0): number {
    return (node as Node | null)?.range?.[0] ?? fallback;
  }

  /** A typo of something known is an error; anything else may just be new. */
  private unknown(
    offset: number,
    what: string,
    name: string,
    known: string[],
    lenient = false,
  ): void {
    const guess = closest(name, known);
    this.add(
      offset,
      guess
        ? `Unknown ${what} "${name}". Did you mean "${guess}"?`
        : `Unknown ${what} "${name}".`,
      guess && !lenient && !this.newerMaestro ? 'error' : 'warning',
    );
  }

  commands(node: unknown): void {
    if (!isSeq(node)) return;
    for (const item of node.items) this.command(item);
  }

  private command(item: unknown): void {
    if (isScalar(item)) {
      const name = String(item.value);
      const command = COMMANDS.get(name);
      if (!command) {
        this.unknown(this.at(item), 'command', name, [...COMMANDS.keys()]);
      } else if (!command.bareString) {
        this.add(this.at(item), `"${name}" needs a value.`);
      }
      return;
    }
    if (isSeq(item)) {
      this.add(
        this.at(item),
        'A command is a name with its options, such as "tapOn: Submit", not a list.',
      );
      return;
    }
    if (!isMap(item) || item.items.length === 0) return;

    const pairs = item.items as Pair[];
    const known = pairs.filter((pair) => COMMANDS.has(keyOf(pair)));
    for (const pair of pairs) {
      const name = keyOf(pair);
      const command = COMMANDS.get(name);
      if (command) {
        this.commandValue(command, pair, this.at(pair.key));
      } else if (known.length > 0) {
        this.add(
          this.at(pair.key),
          `"${name}" is not a command. If it belongs to "${keyOf(known[0])}", indent it further.`,
        );
      } else {
        this.unknown(this.at(pair.key), 'command', name, [...COMMANDS.keys()]);
      }
    }
  }

  private commandValue(command: Command, pair: Pair, offset: number): void {
    const { value } = pair;
    if (value === null || (isScalar(value) && value.value === null)) {
      this.add(
        offset,
        command.bareString
          ? `"${command.name}:" has no value. Remove the colon, or add a value.`
          : `"${command.name}" needs a value.`,
      );
      return;
    }
    if (isScalar(value)) {
      this.allowedValue(command.name, value, command.shorthand?.values);
      if (command.name === 'runFlow') this.reference(value);
      return;
    }
    if (!isMap(value)) return;

    if (command.selector) {
      this.selector(value);
      return;
    }
    const args = [
      ...command.arguments,
      ...command.variants.flatMap((variant) => variant.arguments),
    ];
    // Maestro takes any value for some commands (inputText, evalScript), and
    // ignores what it doesn't know in those with several forms (swipe).
    const anyValue = command.shorthand?.kind === 'ANY';
    this.argumentsOf(
      command.name,
      value,
      args,
      anyValue || command.variants.length > 0,
    );
    if (anyValue) return;

    const present = value.items.map((p) => keyOf(p as Pair));
    for (const arg of command.arguments) {
      if (arg.required && !names([arg]).some((n) => present.includes(n))) {
        this.add(offset, `"${command.name}" needs "${arg.name}".`);
      }
    }
    const oneOf = command.requiredOneOf;
    if (oneOf && !oneOf.names.some((n) => present.includes(n))) {
      this.add(
        offset,
        `"${command.name}" needs ${oneOf.names.map((n) => `"${n}"`).join(' or ')}.`,
      );
    }
  }

  private selector(value: YAMLMap): void {
    this.argumentsOf('selector', value, SELECTOR);
  }

  private argumentsOf(
    owner: string,
    map: YAMLMap,
    args: Argument[],
    lenient = false,
  ): void {
    const byName = new Map<string, Argument>();
    for (const arg of [...COMMON, ...args]) {
      for (const name of names([arg])) byName.set(name, arg);
    }
    for (const pair of map.items as Pair[]) {
      const name = keyOf(pair);
      if (name === '<<') continue;
      const arg = byName.get(name);
      if (!arg) {
        this.unknown(
          this.at(pair.key),
          owner === 'selector' ? 'property' : `"${owner}" property`,
          name,
          [...byName.keys()],
          lenient,
        );
        continue;
      }
      const { value } = pair;
      if (arg.kind === 'SELECTOR' && isMap(value)) this.selector(value);
      else if (arg.name === 'commands') this.commands(value);
      else if (arg.name === 'when' || arg.name === 'while') {
        this.condition(value);
      } else if (arg.kind === 'ENUM' && isScalar(value)) {
        this.allowedValue(name, value, arg.values);
      }
      if (name === 'file' && (owner === 'runFlow' || owner === 'retry')) {
        this.reference(value);
      }
    }
  }

  private condition(node: unknown): void {
    if (!isMap(node)) return;
    for (const pair of node.items as Pair[]) {
      if (
        ['visible', 'notVisible'].includes(keyOf(pair)) &&
        isMap(pair.value)
      ) {
        this.selector(pair.value);
      }
    }
  }

  private allowedValue(
    name: string,
    node: { value?: unknown; range?: unknown },
    allowed: string[] | undefined,
  ): void {
    const value = String(node.value ?? '');
    if (!allowed || value === '' || isDynamic(value)) return;
    if (allowed.some((v) => v.toLowerCase() === value.toLowerCase())) return;
    const guess = closest(value, allowed);
    this.add(
      this.at(node),
      `"${value}" is not a valid value for "${name}". ${
        guess
          ? `Did you mean "${guess}"?`
          : `Use one of: ${allowed.join(', ')}.`
      }`,
      guess ? 'error' : 'warning',
    );
  }

  private reference(node: unknown): void {
    if (isScalar(node) && typeof node.value === 'string') {
      if (!isDynamic(node.value)) this.flowReferences.push(node.value);
    }
  }
}

function isNewer(version: string | undefined): boolean {
  const [major, minor] = (version ?? '').split('.').map(Number);
  const [knownMajor, knownMinor] = MAESTRO_VERSION.split('.').map(Number);
  return (
    major > knownMajor || (major === knownMajor && (minor || 0) > knownMinor)
  );
}

function keyOf(pair: Pair): string {
  return isScalar(pair.key) ? String(pair.key.value) : '';
}

/**
 * @param maestroVersion the version the flow will run with, if chosen. Newer
 * than the bundled schema, every unknown name is only a warning.
 */
export function checkFlow(text: string, maestroVersion?: string): FlowCheck {
  const lines = new LineCounter();
  const documents = parseAllDocuments(text, {
    lineCounter: lines,
    logLevel: 'silent',
    prettyErrors: false,
    strict: false,
    uniqueKeys: false,
  });
  const checker = new Checker(lines, isNewer(maestroVersion));
  const result = {
    problems: checker.problems,
    flowReferences: checker.flowReferences,
  };
  if (!Array.isArray(documents)) {
    checker.add(0, 'The flow is empty.');
    return result;
  }
  for (const document of documents) {
    for (const error of document.errors) {
      // Maestro accepts this one, but stops reading there.
      if (error.message.startsWith('Unexpected seq-item-ind')) {
        checker.add(
          error.pos[0],
          'Maestro ignores the commands from this line on, because they are indented less than the ones above.',
          'warning',
        );
        return result;
      }
      checker.add(error.pos[0], `Invalid YAML: ${error.message}`);
    }
  }
  // What follows a YAML error is guesswork.
  if (checker.problems.length > 0) return result;

  const contents = documents
    .map((document) => document.contents as Node | null)
    .filter((node) => node && !(isScalar(node) && node.value === null));
  const [config, commands] = contents;
  if (!config) {
    checker.add(0, 'The flow is empty.');
    return result;
  }
  if (isSeq(config)) {
    checker.add(
      config.range?.[0] ?? 0,
      'The flow has no config section. Start it with "appId: <your app id>", then a line with "---", then the commands.',
    );
    checker.commands(config);
    return result;
  }
  if (!isMap(config) || isAlias(config)) return result;

  const keys = (config.items as Pair[])
    .filter(({ value }) => !(isScalar(value) && value.value === null))
    .map(keyOf);
  if (!keys.includes('appId') && !keys.includes('url')) {
    checker.add(
      config.range?.[0] ?? 0,
      'The config section needs "appId" (or "url" for a website).',
    );
  }
  for (const pair of config.items as Pair[]) {
    if (['onFlowStart', 'onFlowComplete'].includes(keyOf(pair))) {
      checker.commands(pair.value);
    }
  }
  if (!isSeq(commands)) {
    checker.add(
      commands?.range?.[0] ?? config.range?.[0] ?? 0,
      'The flow has no list of commands. Put a line with "---" after the config section, then the list of commands.',
    );
  }
  checker.commands(commands);
  return result;
}
