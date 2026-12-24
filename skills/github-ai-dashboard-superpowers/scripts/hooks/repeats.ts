// repeats.ts — how often the stop hook sent an agent back over the same check, so a demand it cannot meet ends (the user, 2026-12-23:
// an agent was asked at 19 stops in a row for the PIDs of ended processes). A check counts, not its words: the AI words each finding
// anew. The count starts again with every turn, and when the user speaks. The user's own questions are never let go.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const MOST = 3;
/** What was let go, one JSON line each, next to the calls of claude.ts. */
const LET_GO = join(process.env.HOME ?? '', '.local/state/github-ai-dashboard/dropped-demands.jsonl');

export interface Demand { check: string; text: string }

/** The demands the agent still hears, and those it heard `MOST` times already. `again`: this stop follows one that sent it back. */
export function capped({ dir, terminalId }: { dir: string; terminalId: string }, again: boolean, demands: Demand[]): { made: Demand[]; dropped: Demand[] } {
  const file = join(dir, 'demands', `${terminalId}.json`);
  const times: Record<string, number> = again && existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const [made, dropped] = [demands.filter(({ check }) => (times[check] ?? 0) < MOST), demands.filter(({ check }) => (times[check] ?? 0) >= MOST)];
  for (const { check } of made) times[check] = (times[check] ?? 0) + 1;
  mkdirSync(join(dir, 'demands'), { recursive: true });
  writeFileSync(file, JSON.stringify(times));
  if (dropped.length) {
    mkdirSync(join(LET_GO, '..'), { recursive: true });
    appendFileSync(LET_GO, dropped.map((one) => `${JSON.stringify({ at: new Date().toISOString(), cwd: process.cwd(), terminal: terminalId, ...one })}\n`).join(''));
  }
  return { made, dropped };
}
