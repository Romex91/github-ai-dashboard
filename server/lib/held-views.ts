/**
 * The terminals views of one checkout a browser holds open. A browser opens
 * at most six connections to one host name, and each checkout's terminals
 * page has a host name of its own: every view of it holds its row stream (in
 * a background tab too) and, while shown, its terminals' stream. A third view
 * left no connection for the keys typed in any of them: the terminals showed
 * their screens and took nothing, without a word (linux-fast, 2026-12-10).
 *
 * The newest view wins: the one just opened is the one the user looks at. The
 * oldest is let go of, and says so (2026-12-15: a new view said "too many views"
 * while old ones, out of sight, kept their terminals).
 */

/** Two views hold at most four connections: two stay free for the keys and the clicks. */
export const VIEWS_PER_CHECKOUT = 2;

export class HeldViews {
  /** By browser and host name: each view's `evict`, the oldest first. */
  private readonly held = new Map<string, (() => void)[]>();

  /**
   * One more view for this browser and host name: how to let go of it. When it
   * already holds VIEWS_PER_CHECKOUT, the oldest is let go of first: its `evict` runs.
   */
  take(key: string, evict: () => void): () => void {
    const views = this.held.get(key) ?? [];
    this.held.set(key, views);
    const letGo = () => {
      const at = views.indexOf(evict);
      if (at >= 0) views.splice(at, 1);
      if (!views.length && this.held.get(key) === views) this.held.delete(key);
    };
    while (views.length >= VIEWS_PER_CHECKOUT) views.shift()!();
    views.push(evict);
    return letGo;
  }
}
