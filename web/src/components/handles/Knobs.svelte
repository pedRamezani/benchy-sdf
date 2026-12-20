<script lang="ts">
  import { untrack } from 'svelte';
  import { type Frame, project, type View } from '../../lib/camera';
  import { type Dot, facing, type Guides, guides, lockTo, opAt, reach, slopes } from '../../lib/handles';
  import { ARM, armsOf, longest, SHORTEST, snap, START, turns } from '../../lib/handles/screen';
  import { heat, hot } from '../../lib/hot.svelte';
  import { AXES, type Box, type NumberParam, type Op, params, type Pipe, type Source, type Vec3 } from '../../lib/ops';
  import { track } from '../../lib/track';
  import Arm from './Arm.svelte';

  /**
   * The dots that set the open operation, such as the points of a path. A dot moves in the plane that faces the viewer
   * most, leaving out an axis that points almost at the viewer. One dot at a time shows an arm per value it sets.
   */
  let { base, pipe, unit, view, frame, guide, selected, other, busy = $bindable(false), remember, hold, release }: {
    base: Box; pipe: Pipe; unit: number; view: View; frame: Frame; guide: Guides; selected?: Op | Source;
    /** While a shape is held, which leaves the dots alone. */ other: boolean; /** While a dot is dragged. */ busy?: boolean;
    remember: () => void; hold: () => void; release: () => void;
  } = $props();

  const knobs = $derived(guide.knobs.map(({ label, at }, n) => ({ n, label, ...project(view, frame, at) })));
  let tug = $state<{ n: number; k?: number; from: Dot; moving: boolean; go: (x: number, y: number) => void }>();
  $effect(() => { busy = !!tug?.moving; });
  // The dot last under the pointer shows its arms, or the first one, so that they are there to be found.
  let picked = $state<number>();
  $effect(() => { track(selected); picked = undefined; });
  const armed = $derived(knobs.length ? Math.min(picked ?? 0, knobs.length - 1) : undefined);
  const guided = $derived(guide.knobs.length ? opAt(pipe, guide.trail) : undefined);
  // A control under the pointer in the panel moves the arms to the dot it belongs to.
  $effect(() => {
    if (!guided || hot.op !== guided) return;
    const n = guide.knobs.findIndex((k) => k.keys.some((key) => key && hot.keys.includes(key)));
    if (n >= 0) untrack(() => (picked = n));
  });
  /** The values a dot, or one of its arms, sets. */
  const keysOf = (n: number, k?: number) => (guide.knobs[n]?.keys ?? []).filter((key, a) => key && (k === undefined || a === k)) as string[];

  /** Where dot `n` would be on the screen for other values, tried on a copy so that the shape only changes once they are rounded. */
  function knobShow(n: number) {
    const { trail, knobs: all } = guide, keys = all[n].keys, op = opAt(pipe, trail), ranges = params(op.id, unit) as NumberParam[];
    const still = $state.snapshot(pipe), copy = opAt(still, trail), at = view, size = { ...frame };
    const where = (w: Vec3) => { keys.forEach((k, a) => { if (k) copy.values[k] = w[a]; }); return guides(base, still, copy).knobs[n].at; };
    const show = (w: Vec3): Dot => { const { x, y } = project(at, size, where(w)); return [x, y]; };
    const v = keys.map((k) => (k ? Number(op.values[k]) : 0)) as Vec3, raw = slopes(show, v, 0.01 * unit), h = 0.01 * unit, here = where(v);
    // Pixels per mm the dot travels, not per unit of the value, so that a value in degrees compares with one in mm.
    const s = raw.map((d, a) => {
      const moved = Math.hypot(...where(v.map((x, i) => (i === a ? x + h : x)) as Vec3).map((x, i) => x - here[i])) / h;
      return moved > 1e-9 ? (d.map((c) => c / moved) as Dot) : ([0, 0] as Dot);
    });
    const long = longest(s), seen = [0, 1, 2].filter((a) => keys[a] && (Math.hypot(...s[a]) / long) * ARM > SHORTEST);
    return { keys, op, show, v, s, long, seen, range: (a: number) => ranges.find((p) => p.key === keys[a])! };
  }
  const knobArms = $derived.by(() => {
    if (armed === undefined) return [];
    const { keys, s, long } = knobShow(armed), { x: cx, y: cy } = project(view, frame, guide.knobs[armed].at), names = guide.knobs[armed].names;
    return armsOf(s, long).filter((a) => keys[a.k]).map((a) => ({ ...a, cx, cy, name: names?.[a.k] ?? AXES[a.k] }));
  });
  function knobMover(n: number, k: number | undefined, x0: number, y0: number) {
    const { keys, op, show, s, seen, range } = knobShow(n);
    let { v } = knobShow(n);
    const free = k !== undefined ? [k] : seen.length < 3 ? seen : facing(s), from = show(v);
    return (x: number, y: number) => {
      v = reach(show, v, free, [from[0] + x - x0, from[1] + y - y0], (a, i) => (turns(range(i)) ? a : Math.min(range(i).max, Math.max(range(i).min, a))), 0.01 * unit);
      for (const a of free) op.values[keys[a]!] = snap(v[a], range(a));
    };
  }

  function grab(e: PointerEvent & { currentTarget: Element }, n: number, k?: number) {
    if (e.button || other || tug) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    tug = { n, k, from: [e.clientX, e.clientY], moving: false, go: () => {} };
  }
  function drag(e: PointerEvent) {
    if (!tug) return;
    if (!tug.moving) {
      if (Math.hypot(e.clientX - tug.from[0], e.clientY - tug.from[1]) < START) return;
      remember();
      hold();
      tug.moving = true;
      if (tug.k === undefined) {
        // A drag that starts along an arm moves along that arm alone; Shift makes it always.
        const { s, seen } = knobShow(tug.n);
        tug.k = lockTo(s, seen.length < 3 ? seen : facing(s), [e.clientX - tug.from[0], e.clientY - tug.from[1]], e.shiftKey);
      }
      tug.go = knobMover(tug.n, tug.k, ...tug.from);
      heat(guided, keysOf(tug.n, tug.k));
    }
    tug.go(e.clientX, e.clientY);
  }
  function drop() {
    if (!tug) return;
    const { moving, n } = tug;
    tug = undefined;
    heat();
    if (moving) release();
    else picked = n;
  }
  /**
   * Arrow keys on a focused dot: left and right change its first value, up and down its last, Page Up and Page Down
   * the middle one of three. One step of the control, ten with Shift.
   */
  function nudge(e: KeyboardEvent, n: number) {
    const keys = keysOf(n), by: Partial<Record<string, [number, number]>> = { ArrowRight: [0, 1], ArrowLeft: [0, -1], ArrowUp: [keys.length - 1, 1], ArrowDown: [keys.length - 1, -1], PageUp: [1, 1], PageDown: [1, -1] };
    const go = by[e.key];
    if (!go || !guided || (e.key.startsWith('Page') && keys.length < 3)) return;
    e.preventDefault();
    const key = keys[go[0]], p = params(guided.id, unit).find((q) => q.key === key) as NumberParam;
    const next = Number(guided.values[key]) + go[1] * p.step * (e.shiftKey ? 10 : 1);
    remember();
    guided.values[key] = Number((turns(p) ? ((next % 360) + 360) % 360 : Math.min(p.max, Math.max(p.min, next))).toPrecision(9));
    picked = n;
    heat(guided, [key]);
  }
  const lit = (k: number) => tug?.k === k || (!tug && hot.op === guided && hot.keys.length === 1 && keysOf(armed!, k)[0] === hot.keys[0]);
</script>

{#if armed !== undefined && knobArms.length}
  <svg aria-hidden="true">
    {#each knobArms as { k, x, y, length, cx, cy, name } (k)}
      <g transform="translate({cx} {cy})">
        <Arm {x} {y} {length} {name} on={lit(k)} data-knob-arm={AXES[k]}
          onpointerdown={(e) => grab(e, armed, k)} onpointermove={drag} onlostpointercapture={drop} onpointerenter={() => !tug && heat(guided, keysOf(armed, k))} onpointerleave={() => !tug && heat()} />
      </g>
    {/each}
  </svg>
{/if}
{#each knobs as { n, label, x, y } (n)}
  <button type="button" class="dot open" data-knob={n} style:translate="{x}px {y}px" aria-label="Move {label}" aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown" title="Drag to move {label}, or use the arrow keys"
    onkeydown={(e) => nudge(e, n)} onfocus={() => { picked = n; heat(guided, keysOf(n)); }} onblur={() => heat()} onpointerdown={(e) => grab(e, n)} onpointermove={drag} onlostpointercapture={drop}
    onpointerenter={() => { if (tug) return; picked = n; heat(guided, keysOf(n)); }} onpointerleave={() => !tug && heat()}></button>
{/each}
