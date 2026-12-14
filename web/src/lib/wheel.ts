/** Wheel travel in pixels per step of a trackpad. A mouse gives more than this per notch, and that is one step too. */
const TRAVEL = 30;
/** A pause this long, in ms, ends a gesture. */
const PAUSE = 250;

let last = { at: -Infinity, over: undefined as unknown };
if (typeof window !== 'undefined') window.addEventListener('wheel', (e) => {
  // Where the gesture began is what it belongs to: scrolling the panel must not change the fields that pass by.
  last = { at: e.timeStamp, over: e.timeStamp - last.at > PAUSE ? e.target : last.over };
}, { capture: true, passive: true });

/** Turns scrolling over a field into steps: up is +1, down is -1. `first` marks the start of a gesture. */
export function wheel(step: (by: 1 | -1, first: boolean) => void) {
  return (node: HTMLElement) => {
    let at = -Infinity, travel = 0;
    const on = (e: WheelEvent) => {
      if (e.ctrlKey || last.over !== node || !e.deltaY) return; // ctrl zooms the page
      e.preventDefault();
      const first = e.timeStamp - at > PAUSE, delta = e.deltaY * (e.deltaMode ? TRAVEL : 1);
      at = e.timeStamp;
      travel = first || travel * delta < 0 ? delta : travel + delta;
      if (!first && Math.abs(travel) < TRAVEL) return;
      travel = 0;
      step(delta < 0 ? 1 : -1, first);
    };
    node.addEventListener('wheel', on, { passive: false });
    return () => node.removeEventListener('wheel', on);
  };
}
