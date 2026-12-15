// tier.ts — which model judges a turn, chosen in code by the time since the
// user last spoke (typed, or answered on the dashboard), never by a judge:
// right after they spoke, Haiku, so the agent answers them fast; later, Opus.
import type { HookContext } from './context.ts';

const MIN = 60_000;

export const modelFor = (sinceSpokeMs: number): 'haiku' | 'opus' => (sinceSpokeMs < MIN ? 'haiku' : 'opus');

/** When the user last spoke to this terminal: a typed line, or an answer on the dashboard. 0 when never. */
export function lastSpoke(of: HookContext): number {
  return Math.max(0, ...of.said.map((one) => one.at), ...of.artifacts.map((a) => a.answeredAt ?? 0));
}
