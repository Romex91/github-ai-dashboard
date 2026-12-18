// A short nickname for each repository the dashboard knows, for places too
// narrow for its name: a terminals tab's title (`<nickname>:<task>`). Made at
// the same time as the repos' colours (lib/repo-colors.ts), by one AI call each
// time a repository joins the set, and kept in `data/repo-nicknames.json`: as
// the word a person would call it by, never two alike: `github-ai-dashboard`
// next to `github-status` is `dashboard`; `popmenu` is `pop`, and once
// `pophotels` joins it, the two become `popmenu` and `pophotels`.
import { readJson, writeJson } from '../lib/json-file.ts';
import { askJson } from './claude.ts';
import { models } from './models.ts';

/** Naming every repo at once is one long answer: more than the 60 seconds a short question gets. */
const NAMING_MS = 180_000;

const PATH = new URL('../../data/repo-nicknames.json', import.meta.url).pathname;

/** Repo short-name, lowercased (`FizzBuzz` and `fizzbuzz` are one repo to a reader) -> nickname. */
export type RepoNicknames = Record<string, string>;

interface Saved { repos: string[]; nicknames: RepoNicknames; prompt?: string }

const PROMPT = 'Give each of these repositories a nickname for a browser tab title: one short word a person would call it by, lowercase. '
  + 'Take the word that tells it apart from the others, not its first letters: "github-ai-dashboard" next to "github-status" is "dashboard" '
  + '(and "github-status" is "status"), never "gia" or "github-ai-dashboard". A long single word is cut to a short form that still reads as it '
  + '("popmenu" is "pop", "printivity" is "print"). Never a single letter. No two nicknames the same, and none that could be read as another repo: '
  + 'when two repos would get one nickname, give each a word of its own ("popmenu" next to "pophotels" is "popmenu" and "pophotels").';

const SHAPE = {
  type: 'object',
  properties: { nicknames: { type: 'array', items: { type: 'object', properties: { repo: { type: 'string' }, nickname: { type: 'string' } }, required: ['repo', 'nickname'] } } },
  required: ['nicknames'],
};

/**
 * The question last asked that failed (no answer, or two nicknames alike): not
 * asked again until a repo joins, the question changes or the server restarts.
 * It is every repo at once, a long answer, and the refresh that asks it comes
 * every 15 minutes; meanwhile a tab shows the repo's name, as before the answer.
 */
let failed = '';

export const loadRepoNicknames = (): RepoNicknames => readJson<Saved>(PATH, { repos: [], nicknames: {} }).nicknames;

/** The nicknames of these repos and every one named before; asked again only when the set grew. */
export async function updateRepoNicknames(repoNames: string[]): Promise<RepoNicknames> {
  const saved = readJson<Saved>(PATH, { repos: [], nicknames: {} });
  const repos = [...new Set([...saved.repos, ...repoNames.map((name) => name.toLowerCase())])].sort();
  // Asked again when a repo joins, or when the question itself changed.
  if (repos.join('\n') === saved.repos.join('\n') && saved.prompt === PROMPT) return saved.nicknames;
  const prompt = `${PROMPT}\n\n${repos.join('\n')}`;
  if (prompt === failed) return saved.nicknames;
  failed = prompt;
  const answer = await askJson<{ nicknames: { repo: string; nickname: string }[] }>({ model: models.of('terminalName'), prompt, schema: SHAPE, reason: 'nicknames for the repositories', timeout: NAMING_MS });
  const nicknames: RepoNicknames = Object.fromEntries(repos.map((repo) => [repo, answer.nicknames.find((each) => each.repo === repo)?.nickname.trim() || repo]));
  const twice = Object.values(nicknames).filter((nickname, at, all) => all.indexOf(nickname) !== at);
  if (twice.length) throw new Error(`The repositories' nicknames are not all different (${twice.join(', ')}): ${JSON.stringify(nicknames)}`);
  writeJson(PATH, { repos, nicknames, prompt: PROMPT }, 2);
  failed = '';
  return nicknames;
}
