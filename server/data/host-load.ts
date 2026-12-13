// How busy a machine is: CPU, memory, swap and the disk of its home folder.
//
// ONE shell snippet says it on every machine, Linux or macOS: host-watch.ts
// runs it in each round of an ssh host's watch, and watchLocalLoad() runs it
// here, in a loop of its own. It prints one line:
//
//   load <cpu %> <mem free> <mem total> <swap free> <swap total> <disk free> <disk total>
//
// sizes in kB, and `-` for a CPU not known yet (Linux compares two looks).
//
// A load changes by itself, all the time: there is nothing to watch, so this
// is a look every few seconds — the one timer here, and it runs on the machine
// itself, at no network cost.
//
// READ-ONLY: /proc, vm_stat, sysctl, iostat, df.
import { spawn, type ChildProcess } from 'node:child_process';
import type { MachineLoad } from '../../shared/types.ts';
import { machineName } from './machine-name.ts';

/** Between two looks at this machine. */
const LOCAL_SECONDS = 5;

/**
 * One look, as shell. Linux keeps the last look's CPU counters in `load_t` and
 * `load_i` (the snippet runs in a loop); macOS's iostat samples a second itself.
 * No `${` anywhere: it lives in template literals.
 */
export const LOAD_SNIPPET = `
if [ -r /proc/stat ]; then
  set -- $(head -n 1 /proc/stat); shift
  t=0; for v in "$@"; do t=$((t + v)); done; i=$(($4 + $5))
  if [ -n "$load_t" ] && [ $((t - load_t)) -gt 0 ]; then cpu=$((100 * ((t - load_t) - (i - load_i)) / (t - load_t))); else cpu=-; fi
  load_t=$t; load_i=$i
  mem=$(awk '/^MemAvailable:/ { a = $2 } /^MemTotal:/ { t = $2 } /^SwapFree:/ { sf = $2 } /^SwapTotal:/ { st = $2 } END { print a + 0, t + 0, sf + 0, st + 0 }' /proc/meminfo)
else
  cpu=$(iostat -n 0 -c 2 -w 1 2>/dev/null | tail -n 1 | awk '{ print int(100 - $(NF - 3) + 0.5) }')
  mem=$(vm_stat | awk -v total="$(sysctl -n hw.memsize)" -v swap="$(sysctl -n vm.swapusage)" '
    /page size of/ { ps = $8 } /^Pages free/ { f = $3 } /^Pages inactive/ { n = $3 } /^Pages speculative/ { s = $3 } /^Pages purgeable/ { p = $3 }
    END { split(swap, w, " "); print int((f + n + s + p) * ps / 1024), int(total / 1024), int(w[9] * 1024), int(w[3] * 1024) }')
fi
disk=$(df -Pk "$HOME" 2>/dev/null | awk 'NR == 2 { print $4, $2 }')
[ -n "$cpu" ] || cpu=-
printf 'load %s %s %s\\n' "$cpu" "$mem" "$disk"
`;

/** A `load …` line as the snippet printed it; null for one that does not read as one. */
export function parseLoad(line: string): MachineLoad | null {
  const parts = line.split(' ');
  if (parts[0] !== 'load' || parts.length !== 8) return null;
  const [cpu, ...sizes] = parts.slice(1);
  const kb = sizes.map(Number);
  if (kb.some((n) => !Number.isFinite(n))) return null;
  const [memFree, memTotal, swapFree, swapTotal, diskFree, diskTotal] = kb as [number, number, number, number, number, number];
  return { cpu: cpu === '-' || cpu === '' ? null : Number(cpu), memFree, memTotal, swapFree, swapTotal, diskFree, diskTotal };
}

/**
 * This machine's load, every LOCAL_SECONDS, for as long as the dashboard runs:
 * one `sh` running the snippet in a loop. A loop that ends (it should not) is
 * said in the console and not started again: the dialogs then show the last look.
 */
export function watchLocalLoad(onLoad: (load: MachineLoad) => void): ChildProcess {
  const sh = spawn('sh', [], { stdio: ['pipe', 'pipe', 'inherit'] });
  let pending = '';
  sh.stdout!.on('data', (chunk: Buffer) => {
    const lines = (pending + chunk.toString('utf8')).split('\n');
    pending = lines.pop()!;
    for (const line of lines) {
      const load = parseLoad(line);
      if (load) onLoad(load);
    }
  });
  sh.on('close', (code) => console.error(`${machineName()}'s load: the look ended (${code}); the dialogs keep the last one`));
  sh.stdin!.end(`cd "$HOME" || exit 1\nwhile :; do\n${LOAD_SNIPPET}\nsleep ${LOCAL_SECONDS}\ndone\n`);
  sh.unref();
  return sh;
}
