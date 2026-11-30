// Artifacts: what an agent attached to a checkout for a person to look at.
//
// The writer is not this server. It is `scripts/artifact` of the
// github-ai-dashboard-superpowers skill (skills/), run by an agent inside the checkout — on
// this machine or on an ssh host that cannot reach the dashboard at all. So the
// store is plain files in the checkout's own git directory, and this module
// only reads them (and removes one when asked), through runIn() like every
// other command in a clone:
//
//   <git dir>/ai-dashboard/artifacts/<id>/
//     meta              title, file, created, commit, branch — key=value lines
//     file/<name>       the artifact
//     status            `git status --short` when it was attached
//     uncommitted.diff  `git diff HEAD` when it was attached
import { runIn } from '../lib/helpers.ts';
import { cloneAddr, type Artifact, type ArtifactKind, type ArtifactList, type ArtifactRow, type ShownArtifact } from '../../shared/types.ts';

const STORE = '"$(git rev-parse --absolute-git-dir)/ai-dashboard/artifacts"';
/** Between two artifacts in the listing, and between two checkouts: bytes no title, file name or path holds. */
const RECORD = '\x1e';
const CHECKOUT = '\x1d';
/** Prints the artifacts of the checkout the shell is in. Prints nothing when there are none, or it is no checkout. */
const LIST = `d=${STORE}
[ -d "$d" ] && for m in "$d"/*/meta; do
  [ -f "$m" ] || continue
  a=\${m%/meta}
  f=$(sed -n 's/^file=//p' "$m")
  printf '\\036id=%s\\npath=%s\\nbytes=%s\\nchanged=%s\\n' "\${a##*/}" "$a/file/$f" "$(wc -c < "$a/file/$f" | tr -d ' ')" "$(wc -l < "$a/status" | tr -d ' ')"
  cat "$m"
done 2>/dev/null
:`;
/** Text longer than this is shown, and given to the judge, cut. */
const INLINE_BYTES = 100_000;
/** The in-depth judge reads this many of the newest artifacts, and this much of each. */
const JUDGE_ARTIFACTS = 5;
const JUDGE_CHARS = 6000;
/**
 * How far behind the newest artifact another one may be and still count as the
 * same stretch of work. Measured from the NEWEST artifact, not from now: a
 * checkout nobody touched for a month still shows its last report.
 */
const FRESH_MS = 12 * 60 * 60 * 1000;
/** Larger than this is not carried through a command's output at all. */
const MAX_BYTES = 20_000_000;

const KINDS: Record<string, ArtifactKind> = {
  md: 'text', txt: 'text', log: 'text', json: 'text', diff: 'text', patch: 'text', csv: 'text', yml: 'text', yaml: 'text', xml: 'text',
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', svg: 'image',
  html: 'html', htm: 'html',
};

function sh(addr: string, script: string, args: string[], reason: string): Promise<string> {
  // The script is the same every time and says nothing; the syscall log gets the reason instead.
  return runIn(addr, 'sh', ['-c', script, 'sh', ...args], { reason, display: reason });
}

/** An id as `artifact add` makes them. */
const isId = (id: string): boolean => /^[A-Za-z0-9-]+$/.test(id);

/** Checked before an id is put in a path. */
function assertId(id: string): void {
  if (!isId(id)) throw new Error(`Not an artifact id: ${JSON.stringify(id)}`);
}

/** What LIST printed for one checkout, as artifacts with their versions, newest first. */
function parse(out: string): Artifact[] {
  const found = out.split(RECORD).filter(Boolean).map((record) => {
    const field = new Map(record.split('\n').filter(Boolean).map((line) => {
      const at = line.indexOf('=');
      return [line.slice(0, at), line.slice(at + 1)] as const;
    }));
    const text = (name: string): string => field.get(name) ?? '';
    const file = text('file');
    return {
      id: text('id'),
      title: text('title'),
      file,
      kind: KINDS[file.split('.').pop()!.toLowerCase()] ?? 'other',
      created: text('created'),
      commit: text('commit'),
      branch: text('branch'),
      path: text('path'),
      changedFiles: Number(field.get('changed')),
      bytes: Number(field.get('bytes')),
      version: 0,
      versions: 0,
    };
  })
    // The id ends up in element ids and URLs. A `meta` file is written by
    // whoever attached the artifact — an agent, or anything on an ssh host —
    // and its lines are read after the directory's own `id=` line, so a `meta`
    // can name its own id. One that is not an id is not listed at all.
    .filter((artifact) => isId(artifact.id))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  // Same file name, attached again: the next version of the same artifact.
  const versions = new Map<string, number>();
  for (const artifact of found) {
    artifact.version = (versions.get(artifact.file) ?? 0) + 1;
    versions.set(artifact.file, artifact.version);
  }
  for (const artifact of found) artifact.versions = versions.get(artifact.file)!;
  return found.reverse();
}

/** The artifacts of the checkout at `addr` (a clone address), newest first. */
export async function list(addr: string): Promise<Artifact[]> {
  return parse(await sh(addr, LIST, [], `artifacts in ${addr}`));
}

/**
 * Every artifact of many checkouts on ONE machine (`host`, or null for this
 * one), in one command: the Artifacts tab is built on every pass, and a
 * command per checkout would be thirty of them, each a round trip over ssh.
 * A path that is gone since the walk is skipped.
 */
export async function overview(host: string | null, paths: string[]): Promise<ArtifactRow[]> {
  if (!paths.length) return [];
  const out = await sh(cloneAddr(host, '/'), `for p in "$@"; do
  cd "$p" 2>/dev/null || continue
  printf '\\035%s\\n' "$p"
  ${LIST}
done`, paths, `artifacts of ${paths.length} checkouts${host ? ` on ${host}` : ''}`);
  return out.split(CHECKOUT).filter(Boolean).flatMap((block) => {
    const end = block.indexOf('\n');
    const all = parse(end < 0 ? '' : block.slice(end + 1));
    const addr = cloneAddr(host, end < 0 ? block : block.slice(0, end));
    return all.map((artifact) => ({ addr, artifact, fresh: isFresh(artifact, all[0]!) }));
  });
}

/** Is this what the latest stretch of work left: the newest version, attached close to the newest artifact of all? */
function isFresh(artifact: Artifact, newest: Artifact): boolean {
  return artifact.version === artifact.versions && Date.parse(newest.created) - Date.parse(artifact.created) <= FRESH_MS;
}

async function requireArtifact(addr: string, id: string): Promise<Artifact> {
  assertId(id);
  const artifact = (await list(addr)).find((entry) => entry.id === id);
  if (!artifact) throw new Error(`No artifact ${id} in ${addr}. It may have been removed; reopen the dialog.`);
  return artifact;
}

/** One file of an artifact's directory, whole. base64 on the way, because a command's output is text. */
async function bytesOf(addr: string, id: string, path: string): Promise<Buffer> {
  return Buffer.from(await sh(addr, `base64 < ${STORE}/"$1"`, [`${id}/${path}`], `read artifact ${id}`), 'base64');
}

/** An artifact's own file, or the uncommitted diff recorded with it. */
export async function raw(addr: string, id: string, part: 'file' | 'diff'): Promise<{ artifact: Artifact; bytes: Buffer }> {
  const artifact = await requireArtifact(addr, id);
  if (part === 'file' && artifact.bytes > MAX_BYTES) throw new Error(`Artifact ${id} is ${artifact.bytes} bytes; open it in the checkout instead.`);
  return { artifact, bytes: await bytesOf(addr, id, part === 'diff' ? 'uncommitted.diff' : `file/${artifact.file}`) };
}

/**
 * What an HTML artifact says, without the page around it: no styles, no code,
 * no inlined images. The annotations of an annotated diff are JSON in a script
 * tag, and they are the point of it, so those stay.
 */
function htmlText(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->|<style[\s\S]*?<\/style>|<script(?![^>]*application\/json)[\s\S]*?<\/script>/gi, ' ')
    .replace(/data:[a-z/+.-]+;base64,[A-Za-z0-9+/=]+/g, '(image)')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
}

function withText(addr: string, artifacts: Artifact[]): Promise<ShownArtifact[]> {
  return Promise.all(artifacts.map(async (artifact) => ({
    ...artifact,
    text: artifact.kind === 'text' ? (await bytesOf(addr, artifact.id, `file/${artifact.file}`)).subarray(0, INLINE_BYTES).toString('utf8') : null,
  })));
}

/** Delete every artifact of the checkout: another branch is being checked out, and they describe the one that is leaving. */
export async function clear(addr: string): Promise<void> {
  await sh(addr, `rm -rf ${STORE}`, [], `clear the artifacts of ${addr}`);
}

/**
 * The artifacts as the dialog shows them, the written ones with their text.
 * The older ones are counted, and read only when `withOlder` asks for them.
 */
export async function shown(addr: string, withOlder: boolean): Promise<ArtifactList> {
  const all = await list(addr);
  const older = all.filter((artifact) => !isFresh(artifact, all[0]!));
  return {
    fresh: await withText(addr, all.filter((artifact) => isFresh(artifact, all[0]!))),
    older: withOlder ? await withText(addr, older) : null,
    olderCount: older.length,
  };
}

export async function remove(addr: string, id: string): Promise<void> {
  const artifact = await requireArtifact(addr, id);
  await sh(addr, `rm -rf ${STORE}/"$1"`, [artifact.id], `remove artifact ${artifact.title}`);
}

/**
 * The fresh artifacts of a checkout, for the in-depth judge's prompt: what the
 * agents working there chose to report, with the state of the code each one
 * describes. Never a superseded version. Empty when there are none.
 */
export async function artifactsForJudge(addr: string): Promise<string> {
  const newest = (await shown(addr, false)).fresh.slice(0, JUDGE_ARTIFACTS);
  return (await Promise.all(newest.map(async (artifact) => {
    // The judge cannot look at a page, but it can read what one says.
    const text = artifact.kind === 'html' ? htmlText((await bytesOf(addr, artifact.id, `file/${artifact.file}`)).toString('utf8')) : artifact.text;
    const state = `attached ${artifact.created}, at commit ${artifact.commit.slice(0, 12)} on ${artifact.branch}, `
      + (artifact.changedFiles ? `with ${artifact.changedFiles} uncommitted file${artifact.changedFiles === 1 ? '' : 's'}` : 'with a clean tree');
    const body = text === null ? `(${artifact.kind === 'image' ? 'an image' : 'not text'}: ${artifact.file}, ${artifact.bytes} bytes)`
      : `\`\`\`\n${text.length > JUDGE_CHARS ? `${text.slice(0, JUDGE_CHARS)}\n… (cut)` : text}\n\`\`\``;
    return `## Artifact "${artifact.title}" (${artifact.file}${artifact.versions > 1 ? `, version ${artifact.version}` : ''})\n\n${state}\n\n${body}`;
  }))).join('\n\n');
}
