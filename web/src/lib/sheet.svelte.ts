import { cubicOut } from 'svelte/easing';
import { Tween } from 'svelte/motion';

/** How much of the sheet shows when it is down: its head. */
export const HEAD = 72;
/** How much of the boat still shows above it when it is all the way up. */
const TOP = 72;
/** Pixels a pointer moves before the sheet follows it. */
const START = 6;

/**
 * The panel on an upright screen: a sheet that pulls up from the bottom over the boat. It rests at one of three
 * heights, and a flick carries it on to the one it would reach.
 */
export class Sheet {
  /** Where it can rest: down, half way, and up. */
  readonly stops: number[];
  /** Which of them it rests at, or heads for. */
  stop = $state(0);
  /** How much of it shows right now, in pixels. */
  readonly shown = new Tween(HEAD, { duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 240, easing: cubicOut });
  #grab: { y: number; from: number; at: number; speed: number; moved: boolean } | undefined;

  /** `height` is that of the screen. Must be made while a component starts, as it follows its stop from then on. */
  constructor(height: () => number) {
    this.stops = $derived([HEAD, Math.round(height() * 0.5), height() - TOP]);
    $effect(() => { this.shown.target = this.stops[this.stop]; });
  }

  grab(e: PointerEvent & { currentTarget: HTMLElement }) {
    e.currentTarget.setPointerCapture(e.pointerId);
    this.#grab = { y: e.clientY, from: this.shown.current, at: e.timeStamp, speed: 0, moved: false };
  }
  drag(e: PointerEvent) {
    const g = this.#grab;
    if (!g || (!g.moved && Math.abs(e.clientY - g.y) < START)) return;
    const to = Math.min(this.stops[2], Math.max(HEAD, g.from + g.y - e.clientY));
    g.speed = (to - this.shown.current) / Math.max(1, e.timeStamp - g.at);
    g.at = e.timeStamp;
    g.moved = true;
    void this.shown.set(to, { duration: 0 });
  }
  /** Lets go: a drag goes to the stop nearest where a flick would end up, a tap opens it half way or closes it. */
  drop() {
    const g = this.#grab;
    if (!g) return;
    if (g.moved) {
      const aim = this.shown.current + g.speed * 180, away = this.stops.map((s) => Math.abs(s - aim));
      this.stop = away.indexOf(Math.min(...away));
      this.shown.target = this.stops[this.stop];
    } else this.stop = this.stop === 1 ? 0 : 1;
    this.#grab = undefined;
  }
  /** Opens it half way, or closes it. */
  toggle() { this.stop = this.stop ? 0 : 1; }
  /**
   * The keys on its handle, so that every stop is reached without dragging: Enter and Space as a tap, up and down to the
   * next stop, Home and End to the lowest and highest. Returns whether the key was one of them.
   */
  key(key: string): boolean {
    const to: Partial<Record<string, number>> = { ArrowUp: this.stop + 1, ArrowDown: this.stop - 1, PageUp: this.stop + 1, PageDown: this.stop - 1, Home: 0, End: this.stops.length - 1 };
    if (key === 'Enter' || key === ' ') this.toggle();
    else if (to[key] !== undefined) this.stop = Math.min(this.stops.length - 1, Math.max(0, to[key]));
    else return false;
    return true;
  }
}
