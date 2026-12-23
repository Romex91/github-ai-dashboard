// The replies of earlier snapshot recordings, kept on disk by what was asked. Each run has its own folder, ports,
// ids and clock, all of them in the prompts: they are left out of the key, and put back in a reply served again.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { callKey, commandCache, runHost } from '../../twin-servers/command-cache.mjs';

const KEPT_IN = '.cache/github-ai-dashboard-snapshot-replies';
const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
/** A port of the run's dashboard, where its prompts name one. */
export const PORT = '(?<=localhost:|127\\.0\\.0\\.1:|Forwarded ports: (?:\\d+, )*)\\d{4,5}\\b';
const RUN_VALUES = new RegExp([
  '(?<time>\\b20\\d\\d-\\d\\d-\\d\\d[T ]\\d\\d:\\d\\d(?::\\d\\d)?(?:\\.\\d+)?Z?|\\[\\d\\d:\\d\\d:\\d\\d\\])',
  '(?<artifact>\\b20\\d{6}-\\d{6}-\\d+(?:-\\d+)?\\b)',
  `(?<session>\\b${uuid}\\b)`,
  `(?<port>${PORT})`,
  '(?<checkout>[\\w-]{60,})',
].join('|'), 'g');

/** `text` without what only this run has, and those values in their order. `root` is the run's folder. */
function withoutRun(text, root) {
  const values = [];
  const seen = new Map();
  const shape = text.replaceAll(root, '<run>').replace(RUN_VALUES, (value, ...rest) => {
    const kind = Object.entries(rest.at(-1)).find(([, found]) => found)[0];
    // A dashboard link names its checkout in base64: any other long word is the prompt's own.
    if (kind === 'checkout' && !Buffer.from(value, 'base64url').toString().includes(root)) return value;
    values.push(value);
    // Two times may fall in one second or not. Any other value is the same thing wherever it stands.
    if (kind === 'time') return '<time>';
    if (!seen.has(value)) seen.set(value, `<${kind} ${seen.size}>`);
    return seen.get(value);
  });
  return { shape, values };
}

/** What a call may read besides its prompt: with tools (the in-depth judge), the files of the checkout it runs in. */
function readable(args) {
  if (!args.includes('--tools') || !args[args.indexOf('--tools') + 1]) return [];
  return readdirSync('.', { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && !/^\.git(\/|$)/.test(entry.parentPath))
    .map(entry => join(entry.parentPath, entry.name)).sort().map(path => [path, readFileSync(path, 'utf8')]);
}

/** Keep the replies of the run in `root`. Only a recording that passed may: a reply that failed one would fail every later one. */
export function keepReplies(root) {
  if (existsSync(join(root, 'replies'))) cpSync(join(root, 'replies'), join(homedir(), KEPT_IN), { recursive: true });
}

/** Ask the real CLI, or give the reply an earlier recording got to the same request. `root` is this run's folder, `env` the real environment. */
export async function askOnce({ live, args, input, env, root, fresh }) {
  const asked = withoutRun(JSON.stringify([args, input]).replaceAll('\\n', '\n'), root);
  // A resumed session goes on from an earlier request, so that one is part of what is asked.
  const session = args[args.findIndex(arg => arg === '--session-id' || arg === '--resume') + 1];
  const inSession = args.includes('--session-id') || args.includes('--resume');
  const sessionFile = join(root, `session-${session}.json`);
  const before = inSession && existsSync(sessionFile) ? JSON.parse(readFileSync(sessionFile, 'utf8')) : { keys: [], live: true };
  const key = callKey('claude', [asked.shape, ...before.keys, ...readable(args).flat()], '');
  const file = name => join(env.HOME, KEPT_IN, `${name}.json`);
  const store = {
    get(name) {
      if (fresh || !existsSync(file(name))) return undefined;
      const kept = JSON.parse(readFileSync(file(name), 'utf8'));
      const now = new Map(kept.values.map((value, index) => [value, asked.values[index]]).reverse());
      const reply = Buffer.from(kept.result.stdout, 'base64').toString().replaceAll(kept.root, root).replace(RUN_VALUES, value => now.get(value) ?? value);
      return { ...kept.result, stdout: Buffer.from(reply).toString('base64') };
    },
    set(name, result) {
      mkdirSync(join(root, 'replies'), { recursive: true });
      writeFileSync(join(root, 'replies', `${name}.json`), JSON.stringify({ root, values: asked.values, result }));
    },
  };
  const answer = commandCache(store, ({ code, stdout }) => code === 0 && !JSON.parse(Buffer.from(stdout, 'base64').toString()).is_error);
  const { result, source } = await answer(key, async () => {
    if (!before.live) {
      // The CLI never opened this session: its first reply came from here. Forget that reply, so the next run asks for both.
      for (const name of before.keys) rmSync(file(name), { force: true });
      writeFileSync(join(root, 'ask-again'), key);
      return { code: 1, stdout: '', stderr: Buffer.from('This request goes on from a kept reply, which is forgotten now').toString('base64') };
    }
    return runHost(live, args, Buffer.from(input).toString('base64'), { env, timeout: 190_000 });
  });
  if (inSession) writeFileSync(sessionFile, JSON.stringify({ keys: [...before.keys, key], live: source === 'ran' }));
  const text = part => Buffer.from(part, 'base64').toString();
  return { status: result.code, stdout: text(result.stdout), stderr: text(result.stderr), cached: source === 'cached' };
}
