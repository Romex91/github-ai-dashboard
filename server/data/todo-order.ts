import { join } from 'node:path';
import { readJson, writeJson } from '../lib/json-file.ts';
import { TODO_GROUPS, type TodoGroup } from '../../shared/types.ts';

/**
 * The order of the TODO list's groups, as ONE data directory wants it. Read from
 * its file on every call, like EventSettings: an A/B run has a directory of its own.
 */
export class TodoOrder {
  private readonly file: string;
  constructor(dir: string) { this.file = join(dir, 'todo-order.json'); }

  /** Every group once: the stored order, and a group added later at the end. */
  order(): TodoGroup[] {
    const stored = readJson<{ order: string[] }>(this.file, { order: [] }).order.filter((group): group is TodoGroup => (TODO_GROUPS as readonly string[]).includes(group));
    return [...new Set([...stored, ...TODO_GROUPS])];
  }

  /** One place up or down. At the edge it stays. */
  move(group: string, direction: string): void {
    const order = this.order();
    const at = order.indexOf(group as TodoGroup);
    if (at < 0) throw new Error(`Unknown TODO group: ${group}`);
    if (direction !== 'up' && direction !== 'down') throw new Error(`Unknown direction: ${direction}`);
    const to = direction === 'up' ? at - 1 : at + 1;
    if (to < 0 || to >= order.length) return;
    [order[at], order[to]] = [order[to]!, order[at]!];
    writeJson(this.file, { order });
  }
}
