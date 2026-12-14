<script lang="ts">
  import { type Camera, type Frame, look, project } from '../lib/camera';
  import { facing, type Place, places, put, reach, slopes } from '../lib/handles';
  import { AXES, type Box, type NumberParam, type Op, params, type Pipe, plan, type Source, type Vec3 } from '../lib/ops';

  /** A dot on every shape that can be moved, with an arm per axis on the one that is open for editing. */
  let { base, pipe, unit, cam, frame, aim, selected = $bindable(), remember, hold, release }: { base: Box; pipe: Pipe; unit: number; cam: Camera; frame: Frame; aim: Vec3; selected?: Op | Source; remember: () => void; /** Keep the picture still. */ hold: () => void; release: () => void } = $props();

  const ARM = 64, SHORTEST = 14;
  const view = $derived(look(cam, aim, plan(base, pipe).start));
  const all = $derived(places(base, pipe));
  // A shape on its own has nothing to be placed against, so it only gets a dot when it is open.
  const shown = $derived(all.map((place, i) => ({ place, i, ...project(view, frame, place.at) })).filter(({ place }) => place.item === selected || all.some((p) => p.nested)));

  const coords = ({ item: { values: v } }: Place) => [v.x, v.y, v.z] as Vec3;
  /** Where the dot of one place would be on the screen if it had other coordinates. */
  function shower(i: number) {
    const still = $state.snapshot(pipe) as Pipe, item = places(base, still)[i].item, at = view, size = { ...frame };
    return (v: Vec3): [number, number] => { const { x, y } = project(at, size, places(base, put(still, item, v))[i].at); return [x, y]; };
  }
  const arms = $derived.by(() => {
    const on = shown.find(({ place }) => place.item === selected);
    if (!on) return [];
    const s = slopes(shower(on.i), coords(on.place), 0.01 * unit);
    // One length for all three, so an arm that points at the viewer looks short.
    const long = Math.max(...s.map((d) => Math.hypot(...d)), 1e-9);
    return s.map(([x, y], k) => ({ k, x1: on.x, y1: on.y, x2: on.x + (x / long) * ARM, y2: on.y + (y / long) * ARM, length: (Math.hypot(x, y) / long) * ARM, i: on.i })).filter((a) => a.length > SHORTEST);
  });

  let held = $state<{ i: number; k?: number }>();
  let pull: { show: (v: Vec3) => [number, number]; v: Vec3; free: number[]; off: [number, number] } | undefined;
  function grab(e: PointerEvent & { currentTarget: Element }, i: number, k?: number) {
    if (e.button || held) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    remember();
    hold();
    const place = all[i];
    selected = place.item;
    const show = shower(i), v = coords(place), from = show(v);
    pull = { show, v, free: k === undefined ? facing(slopes(show, v, 0.01 * unit)) : [k], off: [from[0] - e.clientX, from[1] - e.clientY] };
    held = { i, k };
  }
  function drag(e: PointerEvent) {
    if (!pull || !held) return;
    const { item } = all[held.i], ranges = params(item.id, unit).filter((p) => AXES.includes(p.key)) as NumberParam[];
    pull.v = reach(pull.show, pull.v, pull.free, [e.clientX + pull.off[0], e.clientY + pull.off[1]], (x, k) => Math.min(ranges[k].max, Math.max(ranges[k].min, x)), 0.01 * unit);
    for (const k of pull.free) item.values[AXES[k]] = Number((Math.round(pull.v[k] / ranges[k].step) * ranges[k].step).toPrecision(9)) || 0;
  }
  function drop() {
    if (!held) return;
    held = pull = undefined;
    release();
  }
</script>

<div class="handles" class:held>
  <svg aria-hidden="true">
    {#each arms as { k, i, x1, y1, x2, y2, length } (k)}
      {@const on = held?.k === k}
      <g class="arm" class:on role="presentation" data-axis={AXES[k]} onpointerdown={(e) => grab(e, i, k)} onpointermove={drag} onlostpointercapture={drop}>
        <line class="grip" {x1} {y1} {x2} {y2} />
        <line class="edge" {x1} {y1} {x2} {y2} />
        <line class="line" {x1} {y1} {x2} {y2} />
        <circle class="tip" cx={x2} cy={y2} r="5" />
        <text x={x2 + ((x2 - x1) / length) * 15} y={y2 + ((y2 - y1) / length) * 15}>{AXES[k]}</text>
      </g>
    {/each}
  </svg>
  {#each shown as { place, i, x, y } (i)}
    <button type="button" class="dot" class:open={place.item === selected} style:translate="{x}px {y}px" aria-label="Move {place.label}" title="Drag to move {place.label}" onclick={() => (selected = place.item)} onpointerdown={(e) => grab(e, i)} onpointermove={drag} onlostpointercapture={drop}></button>
  {/each}
</div>

<style>
  .handles { position: absolute; inset: 0; overflow: clip; pointer-events: none; }
  svg { position: absolute; inset: 0; width: 100%; height: 100%; }
  .arm { pointer-events: auto; cursor: grab; touch-action: none; }
  .grip { stroke: transparent; stroke-width: 24; stroke-linecap: round; }
  .edge { stroke: var(--color-paper); stroke-width: 6; }
  .line { stroke: var(--color-accent); stroke-width: 2; }
  .tip { fill: var(--color-accent); stroke: var(--color-paper); stroke-width: 2; }
  .arm:hover .line, .arm.on .line { stroke-width: 4; }
  text { fill: var(--color-ink); stroke: var(--color-paper); stroke-width: 4; paint-order: stroke; font-family: var(--font-body); font-size: var(--text-sm); text-anchor: middle; dominant-baseline: central; user-select: none; }
  /* The button is larger than what it shows, so a finger finds it. */
  .dot { position: absolute; left: -14px; top: -14px; display: grid; place-items: center; width: 28px; height: 28px; padding: 0; border: 0; border-radius: var(--radius-pill); background: none; pointer-events: auto; cursor: grab; touch-action: none; }
  .dot::before { content: ""; width: 10px; height: 10px; border: 2px solid var(--color-paper); border-radius: var(--radius-pill); background: var(--color-ink); box-shadow: 0 0 0 1px var(--color-ink); }
  .dot.open::before { background: var(--color-accent); box-shadow: 0 0 0 1px var(--color-accent); }
  .dot:hover::before { width: 14px; height: 14px; }
  .held, .held .arm, .held .dot { cursor: grabbing; }
  @media (pointer: coarse) { .dot { left: -22px; top: -22px; width: 44px; height: 44px; } .dot::before { width: 14px; height: 14px; } .grip { stroke-width: 36; } }
</style>
