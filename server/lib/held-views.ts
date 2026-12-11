/**
 * The terminals views of one checkout a browser holds open. A browser opens
 * at most six connections to one host name, and each checkout's terminals
 * page has a host name of its own: every view of it holds its row stream (in
 * a background tab too) and, while shown, its terminals' stream. A third view
 * left no connection for the keys typed in any of them: the terminals showed
 * their screens and took nothing, without a word (linux-fast, 2026-12-10).
 */

/** Two views hold at most four connections: two stay free for the keys and the clicks. */
export const VIEWS_PER_CHECKOUT = 2;

export class HeldViews {
  private readonly held = new Map<string, number>();

  /** One more view for this browser and host name: how to let go of it, or null when it already holds VIEWS_PER_CHECKOUT. */
  take(key: string): (() => void) | null {
    const count = this.held.get(key) ?? 0;
    if (count >= VIEWS_PER_CHECKOUT) return null;
    this.held.set(key, count + 1);
    let freed = false;
    return () => {
      if (freed) return;
      freed = true;
      const left = (this.held.get(key) ?? 1) - 1;
      if (left) this.held.set(key, left);
      else this.held.delete(key);
    };
  }
}
