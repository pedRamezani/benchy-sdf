/** Undo and redo, over the shape as a link encodes it. */
export class History {
  /** Shapes to go back to, the latest last. */
  past = $state.raw<string[]>([]);
  /** What undo took back, the next one first. It only counts while the shape is still the one undo left behind. */
  #undone = $state.raw<{ at: string; list: string[] }>({ at: '', list: [] });
  /** What redo can bring back. */
  readonly ahead = $derived.by(() => (this.#undone.list.length && this.#undone.at === this.now() ? this.#undone.list : []));

  /** `now` encodes the shape on screen, `restore` shows an encoded one. */
  constructor(private readonly now: () => string, private readonly restore: (hash: string) => void) {}

  /** Keeps the shape as it is, before a change. */
  remember() {
    const now = this.now();
    if (this.past.at(-1) !== now) this.past = [...this.past.slice(-99), now];
  }
  undo() {
    const now = this.now(), back = [...this.past], list = [now, ...this.ahead];
    while (back.at(-1) === now) back.pop();
    const last = back.pop();
    this.past = back;
    if (last === undefined) return;
    this.restore(last);
    this.#undone = { at: this.now(), list };
  }
  redo() {
    const [next, ...list] = this.ahead;
    if (!next) return;
    this.past = [...this.past, this.now()];
    this.restore(next);
    this.#undone = { at: this.now(), list };
  }
  /** Forgets everything, as when another model is opened. */
  clear() { this.past = []; }
}
