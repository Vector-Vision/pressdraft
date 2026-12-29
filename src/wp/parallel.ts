/**
 * A read started early, so that independent reads of a slow site run at the same time. Its failure counts only where
 * it is awaited: in the order of the code, so that the same error wins as when the reads ran one after another, and
 * a read nobody awaits fails without an unhandled rejection.
 */
export function early<T>(read: Promise<T>): Promise<T> {
  read.catch(() => undefined);
  return read;
}

/** At most `limit` tasks at the same time; the others wait in the order they came. */
export class Limiter {
  readonly #limit: number;
  #running = 0;
  readonly #waiting: (() => void)[] = [];

  constructor(limit: number) {
    this.#limit = Math.max(1, Math.floor(limit));
  }

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.#running >= this.#limit) await new Promise<void>((resolve) => this.#waiting.push(resolve));
    else this.#running += 1;
    try {
      return await task();
    } finally {
      const next = this.#waiting.shift();
      // The place passes to the next task; the count stays.
      if (next) next();
      else this.#running -= 1;
    }
  }
}
