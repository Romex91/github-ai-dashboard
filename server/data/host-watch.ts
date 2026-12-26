// home-watch.ts for a machine reached over ssh: says WHEN a skill or a checkout
// changed there, so the dashboard looks again then and not on a timer or on
// every click.
//
// This machine cannot be told about a file changing on another one. So one ssh
// connection per host is kept open, and over it runs a small script ON the
// host that looks every few seconds — at its own disk, which costs no network
// — and prints a word when something is different:
//
//   ready    it is running (after every connect: look at everything once)
//   skills   a file under ~/.claude/skills, or ~/.claude/CLAUDE.md, was added, removed or edited
//   repo <dir>/.git  that checkout appeared, went away, switched branch, or had
//                    its index written (a commit, an add): its "N changed" chip
//   artifacts  an agent attached something to a checkout, or what was attached was cleared
//   peer <json>  the dashboard running ON the host answered /api/peer differently (peer.ts);
//                `peer` alone: it no longer answers
//   load …   how busy the host is, every round (host-load.ts)
//   .        nothing; see below
//
// It looks rather than being told because the one thing every host has is a
// POSIX shell: inotify tools are not installed everywhere, and a whole home
// directory is more than inotify will watch anyway.
//
// The script is READ-ONLY on the host: find, stat, cat, cksum, a GET of the
// host's own dashboard, and the looks of host-load.ts.
//
// The dot on every round is what ends the script when the connection is gone:
// a host that lost its reader gets a broken pipe on the next one. Without it a
// script that had nothing to report would run there for ever.
//
// A host that sleeps or leaves the network is the ordinary case, not an error:
// the connection ends, and it is tried again every RETRY_MS until stop().
import type { ChildProcess } from 'node:child_process';
import { spawnSsh } from '../lib/helpers.ts';
import { ALL_DIRS } from './checkout-dir.ts';
import { hostFindGits } from './repo-scan.ts';
import { PEER_PORT } from './peer.ts';
import { LOAD_SNIPPET, parseLoad } from './host-load.ts';
import type { MachineLoad } from '../../shared/types.ts';

/** Between two looks at the skills and at the branch and index of every known checkout. */
const ROUND_SECONDS = 3;
/** Every this many rounds the home directory is searched for checkouts again; that is the expensive look. */
const FIND_EVERY = 5;
const RETRY_MS = 30_000;

/** One line per file: when it changed, its size, its path — in GNU's spelling of stat, or BSD's. */
const SKILL_FILES = (stat: string): string =>
  `find -L . -type f ! -path '*/node_modules/*' ! -path '*/.git/*' ! -path '*/__pycache__/*' ! -name .DS_Store -exec stat ${stat} {} + 2>/dev/null`;

/** Built at each connect: the checkouts it finds follow the ignored pieces as they stand then (repo-scan.ts). */
const script = (): string => `
cd "$HOME" || exit 1
echo ready
skills_were=; repos_were=; arts_were=; peer_was=; gits=; round=0
while :; do
  skills=$( { (cd "$HOME/.claude/skills" 2>/dev/null && { ${SKILL_FILES(`-c '%Y %s %n'`)} || ${SKILL_FILES(`-f '%m %z %N'`)}; }); stat -L -c '%Y %s' "$HOME/.claude/CLAUDE.md" 2>/dev/null || stat -L -f '%m %z' "$HOME/.claude/CLAUDE.md" 2>/dev/null; } | cksum )
  if [ $((round % ${FIND_EVERY})) -eq 0 ]; then gits=$(${hostFindGits()}); fi
  repos=$(printf '%s\\n' "$gits" | while IFS= read -r g; do [ -n "$g" ] || continue; o=$g; c=$g; if [ -f "$g" ]; then o=$(sed 's/^gitdir: //' "$g"); case $o in (/*) ;; (*) o=\${g%/*}/$o;; esac; c=$o/$(cat "$o/commondir" 2>/dev/null); fi; h=$(cat "$o/HEAD" 2>/dev/null); printf '%s\\t%s %s %s\\n' "$g" "$h" "$(stat -c %Y "$o/index" 2>/dev/null || stat -f %m "$o/index" 2>/dev/null)" "$(cat "$c/refs/remotes/origin/\${h#ref: refs/heads/}" 2>/dev/null)"; done)
  if [ "$skills" != "$skills_were" ]; then [ -z "$skills_were" ] || echo skills; skills_were=$skills; fi
  # A decision answered, or its \`report ask\` gone (a stopped mark, or killed outright), or a queued one shown, changes it too. So does a question typed in a terminal.
  arts=$( { ls ${ALL_DIRS}/*/artifacts; ls -l ${ALL_DIRS}/*/questions/*.json; ls -d ${ALL_DIRS}/*/artifacts/*/answer ${ALL_DIRS}/*/artifacts/*/stopped ${ALL_DIRS}/*/artifacts/*/queued; cat ${ALL_DIRS}/*/artifacts/*/held; for q in ${ALL_DIRS}/*/artifacts/*/ask; do [ -f "$q" ] && kill -0 "$(sed -n 's/.*"pid":\\([0-9]*\\).*/\\1/p' "$q")" 2>/dev/null && echo "$q"; done; } 2>/dev/null | cksum)
  if [ "$repos" != "$repos_were" ]; then
    # Which of them: a line in one listing and not in the other is a checkout that came, went or moved.
    [ "$round" -eq 0 ] || { printf '%s\\n' "$repos_were"; printf '\\036\\n'; printf '%s\\n' "$repos"; } | awk -F '\\t' '
      $0 == "\\036" { now = 1; next }
      !now { was[$0] = 1; next }
      { is[$0] = 1; if (!($0 in was)) moved[$1] = 1 }
      END { for (l in was) if (!(l in is)) { split(l, f, "\\t"); moved[f[1]] = 1 }
            for (g in moved) if (g != "") print "repo " g }'
    repos_were=$repos
  fi
  if [ "$arts" != "$arts_were" ]; then [ -z "$arts_were" ] || echo artifacts; arts_were=$arts; fi
  peer=$(curl -sf -m 2 http://localhost:${PEER_PORT}/api/peer 2>/dev/null | tr -d '\\n')
  # Something else may answer on that port.
  case $peer in '{'*'}') ;; *) peer= ;; esac
  if [ "$peer" != "$peer_was" ]; then printf 'peer %s\\n' "$peer"; peer_was=$peer; fi
${LOAD_SNIPPET}
  echo .
  round=$((round + 1))
  sleep ${ROUND_SECONDS}
done
`;

export interface HostWatch {
  /** True while the script is running on the host: then what it reports can be relied on. */
  readonly connected: boolean;
  /** End it, for good. */
  stop(): void;
  /** Waiting to try the host again (it was away)? Then try it now, not at the end of the wait. */
  retryNow(): void;
}

/**
 * Keep a watch on `host`. `onSkills`, `onRepos` and `onArtifacts` run when the
 * host reports a change, and the first two run each time the connection is
 * made — whatever happened while it was away was not seen. `onRepos` gets the
 * checkouts that changed, as directories on the host, once per round; with
 * none, everything is to be looked at (a new connection). (`onRepos` is what
 * reads the artifacts then: they are read after every walk.) `onLoad` gets
 * the host's load every round, and null when the connection ends.
 */
export function watchHost(host: string, onSkills: () => void, onRepos: (dirs: string[]) => void, onArtifacts: () => void, onPeer: (json: string | null) => void, onLoad: (load: MachineLoad | null) => void): HostWatch {
  let child: ChildProcess | undefined;
  let retry: NodeJS.Timeout | undefined;
  let connected = false;
  let stopped = false;
  /** Between a closed connection and the next try. */
  let waiting = false;

  const connect = (): void => {
    waiting = false;
    // The script goes in on stdin to `sh`, as the clone walk's does. ServerAlive: a host that fell asleep is noticed, not waited for.
    const ssh = spawnSsh(host, ['-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=2'], 'sh');
    child = ssh;
    let pending = '';
    // The checkouts one round reported, handed on together when it ends (its dot).
    let moved: string[] = [];
    ssh.stdout!.on('data', (chunk: Buffer) => {
      const lines = (pending + chunk.toString('utf8')).split('\n');
      pending = lines.pop()!;
      for (const line of lines) {
        if (line === 'ready') { connected = true; console.log(`ssh host ${host}: watching its skills and checkouts`); onSkills(); onRepos([]); }
        else if (line === 'skills') onSkills();
        else if (line.startsWith('repo ')) moved.push(line.slice('repo '.length).replace(/\/\.git$/, ''));
        else if (line === 'artifacts') onArtifacts();
        else if (line.startsWith('peer')) onPeer(line.slice('peer '.length) || null);
        else if (line.startsWith('load ')) { const load = parseLoad(line); if (load) onLoad(load); }
        else if (line === '.' && moved.length) { onRepos(moved); moved = []; }
      }
    });
    // ssh itself could not be started. `close` follows and tries again.
    ssh.on('error', (err) => console.error(`ssh host ${host}: could not start the watch —`, err.message));
    ssh.on('close', () => {
      if (connected) console.log(`ssh host ${host}: the watch ended; trying again every ${RETRY_MS / 1000}s`);
      // Its dashboard is not heard from any more either.
      if (connected) onPeer(null);
      // Nor is its load: a number from before it went away would read as now.
      onLoad(null);
      connected = false;
      waiting = true;
      if (!stopped) retry = setTimeout(connect, RETRY_MS);
    });
    // A host that is away closes the pipe before the script is written. That is the ordinary case this module is built around, and `close` reports it.
    ssh.stdin!.on('error', () => undefined);
    ssh.stdin!.end(script());
  };
  connect();

  return {
    get connected() { return connected; },
    stop() {
      stopped = true;
      clearTimeout(retry);
      child?.kill();
    },
    retryNow() {
      if (!waiting || stopped) return;
      clearTimeout(retry);
      connect();
    },
  };
}
