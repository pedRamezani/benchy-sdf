<script lang="ts">
  import { type Camera, type Frame, look, project } from '../lib/camera';
  import { facing, places, placing, put, reach, settle, slopes, type Stance, stance, turned, where } from '../lib/handles';
  import { AXES, type Box, count, MAX_OPS, type NumberParam, type Op, params, type Pipe, plan, type Source, type Vec3 } from '../lib/ops';

  /** A dot on every shape that can be moved. The one that is open for editing also gets an arm per axis, or rings to turn it. */
  let { base, pipe, unit, cam, frame, aim, selected = $bindable(), remember, hold, release, onfull }: { base: Box; pipe: Pipe; unit: number; cam: Camera; frame: Frame; aim: Vec3; selected?: Op | Source; remember: () => void; /** Keep the picture still. */ hold: () => void; release: () => void; onfull: () => void } = $props();

  type Dot = [number, number];
  const ARM = 64, SHORTEST = 14, RING = 62, OUTSIDE = 1.4;
  const view = $derived(look(cam, aim, plan(base, pipe).start));
  const all = $derived(places(base, pipe));
  // Open is the first line of a pipe, one of the lines that place it, or a Move elsewhere.
  const active = $derived(selected ? all.findIndex((p) => p.item === selected || (p.placed && placing(p.pipe).includes(selected as Op))) : -1);
  // A shape on its own has nothing to be placed against, so it only gets a dot when it is open.
  const shown = $derived(all.map((place, i) => ({ place, i, ...project(view, frame, place.at) })).filter(({ place, i }) => i === active || (place.placed && all.some((p) => p.nested))));
  const on = $derived(shown.find(({ i }) => i === active));

  let wish = $state(false);
  const turning = $derived(wish && !!on?.place.placed);
  // Opening the line of a rotation asks for rings, that of a Move for arms.
  $effect(() => { const id = (selected as Op | undefined)?.id; if (id === 'rotate') wish = true; else if (id === 'translate') wish = false; });

  /** Where the dot of one place would be on the screen if it were moved. */
  function shower(i: number) {
    const still = $state.snapshot(pipe) as Pipe, at = view, size = { ...frame };
    return (v: Vec3): Dot => { put(places(base, still)[i], v, unit); const { x, y } = project(at, size, places(base, still)[i].at); return [x, y]; };
  }
  /** Pixels per mm along each axis, and the largest of them, so that an axis that points at the viewer looks short. */
  const reachOf = (i: number) => { const s = slopes(shower(i), where(all[i]), 0.01 * unit); return { s, long: Math.max(...s.map((d) => Math.hypot(...d)), 1e-9) }; };
  const scale = $derived(on && reachOf(on.i));
  const arms = $derived(!on || !scale || turning ? [] : scale.s.map(([x, y], k) => ({ k, x: (x / scale.long) * ARM, y: (y / scale.long) * ARM, length: (Math.hypot(x, y) / scale.long) * ARM })).filter((a) => a.length > SHORTEST));
  /** The two axes a ring lies in, in the order it turns. */
  const plane = (k: number): [number, number] => [(k + 1) % 3, (k + 2) % 3];
  const rings = $derived(!on || !scale || !turning ? [] : AXES.map((_, k) => {
    const [i, j] = plane(k), { s, long } = scale, N = 72;
    const spot = (n: number) => { const t = (2 * Math.PI * n) / N, c = Math.cos(t), d = Math.sin(t); return { x: ((c * s[i][0] + d * s[j][0]) / long) * RING, y: ((c * s[i][1] + d * s[j][1]) / long) * RING, near: c * view.back[i] + d * view.back[j] }; };
    let front = '', back = '', best = spot(0);
    // Starts where the ring goes out of sight, so each half is one line.
    const from = Math.round(((Math.atan2(view.back[j], view.back[i]) / 2 / Math.PI + 0.25) * N));
    for (let n = 0; n < N; n++) {
      const a = spot(from + n), b = spot(from + n + 1), half = n >= N / 2, to = `L${b.x.toFixed(1)} ${b.y.toFixed(1)}`, start = `M${a.x.toFixed(1)} ${a.y.toFixed(1)}`;
      if (half) front += (front ? '' : start) + to; else back += (back ? '' : start) + to;
      if (a.near > best.near) best = a;
    }
    const far = Math.hypot(best.x, best.y) || 1;
    return { k, front, back, x: best.x * (1 + 14 / far), y: best.y * (1 + 14 / far) };
  }));

  let held = $state<{ i: number; k?: number; turn: boolean; moving: boolean; text: string }>();
  let pull: { from: Dot; was: boolean; go: (x: number, y: number) => boolean } | undefined;
  function grab(e: PointerEvent & { currentTarget: Element }, i: number, k?: number) {
    if (e.button || held) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const was = i === active, turn = turning && k !== undefined;
    pull = { from: [e.clientX, e.clientY], was, go: () => false };
    held = { i, k, turn, moving: false, text: '' };
    if (!was) selected = all[i].item;
  }
  function begin() {
    if (!pull || !held) return;
    remember();
    hold();
    held.moving = true;
    const { i, k, turn } = held, [x0, y0] = pull.from, room = MAX_OPS - count(pipe);
    pull.go = turn ? turner(i, k!, room) : mover(i, k, room, x0, y0);
  }
  function mover(i: number, k: number | undefined, room: number, x0: number, y0: number) {
    const show = shower(i), ranges = params('translate', unit) as NumberParam[], free = k === undefined ? facing(reachOf(i).s) : [k];
    let v = where(all[i]);
    const from = show(v), first = [...v];
    return (x: number, y: number) => {
      v = reach(show, v, free, [from[0] + x - x0, from[1] + y - y0], (a, n) => Math.min(ranges[n].max, Math.max(ranges[n].min, a)), 0.01 * unit);
      return put(all[i], v.map((a, n) => (free.includes(n) ? Number((Math.round(a / ranges[n].step) * ranges[n].step).toPrecision(9)) || 0 : first[n])) as Vec3, unit, room);
    };
  }
  function turner(i: number, k: number, room: number) {
    const { s, long } = reachOf(i), [a, b] = plane(k).map((n) => s[n].map((d) => (d / long) * RING)), det = a[0] * b[1] - a[1] * b[0];
    const { x: cx, y: cy } = project(view, frame, all[i].at), box = layer!.getBoundingClientRect(), first = $state.snapshot(stance(all[i].pipe)) as Stance, hub = all[i].hub;
    // Where on the ring the pointer is. A ring seen from its edge has no inside, so there the way along it counts.
    const flat = Math.abs(det) < 0.25 * RING * RING;
    const spot = (x: number, y: number) => { const p = x - box.left - cx, q = y - box.top - cy; return { c: (p * b[1] - q * b[0]) / det, d: (a[0] * q - a[1] * p) / det, p, q }; };
    const at0 = spot(...pull!.from), front = Math.atan2(view.back[plane(k)[1]], view.back[plane(k)[0]]);
    const line = a.map((v, n) => b[n] * Math.cos(front) - v * Math.sin(front)), n2 = line[0] ** 2 + line[1] ** 2;
    const had = first.turns.at(-1)?.axis === AXES[k] ? first.turns.at(-1)!.degrees : 0;
    let angle = 0, last = Math.atan2(at0.d, at0.c);
    return (x: number, y: number) => {
      const now = spot(x, y);
      let out: boolean;
      if (flat) {
        const p = now.p - at0.p, q = now.q - at0.q;
        angle = ((p * line[0] + q * line[1]) * 180) / Math.PI / n2;
        out = Math.abs(now.p * line[1] - now.q * line[0]) / n2 > OUTSIDE - 1;
      } else {
        const t = Math.atan2(now.d, now.c), by = t - last;
        angle += ((by - 2 * Math.PI * Math.round(by / 2 / Math.PI)) * 180) / Math.PI;
        last = t;
        out = Math.hypot(now.c, now.d) > OUTSIDE;
      }
      const step = out ? 1 : 15, by = Math.abs(angle) < step / 3 ? 0 : Math.round((had + angle) / step) * step - had;
      held!.text = `${Math.round(by * 10) / 10}°`;
      return settle(all[i].pipe, turned(first, hub, AXES[k], by, 0.5 * unit), unit, room);
    };
  }
  function drag(e: PointerEvent) {
    if (!pull || !held) return;
    if (!held.moving) {
      if (Math.hypot(e.clientX - pull.from[0], e.clientY - pull.from[1]) < (e.pointerType === 'touch' ? 6 : 3)) return;
      begin();
    }
    if (!pull.go(e.clientX, e.clientY)) onfull();
  }
  function drop() {
    if (!held) return;
    const { i, k, moving } = held, tapped = !moving && k === undefined && pull!.was, place = all[i];
    held = pull = undefined;
    if (tapped) wish = !turning;
    if (!moving) return;
    if (place.placed) {
      settle(place.pipe, stance(place.pipe), unit, Infinity, true);
      // The line that was open may have been replaced.
      if (active !== i) selected = place.item;
    }
    release();
  }
  let layer = $state<HTMLElement>();
</script>

<div class="handles" class:held class:turning bind:this={layer}>
  {#if on}
    <svg aria-hidden="true">
      <g transform="translate({on.x} {on.y})">
        {#each arms as { k, x, y, length } (k)}
          <g class="part" class:on={held?.k === k} role="presentation" data-arm={AXES[k]} onpointerdown={(e) => grab(e, on.i, k)} onpointermove={drag} onlostpointercapture={drop}>
            <path class="grip" d="M0 0L{x} {y}" />
            <path class="edge" d="M0 0L{x} {y}" />
            <path class="line" d="M0 0L{x} {y}" />
            <circle class="tip" cx={x} cy={y} r="5" />
            <text x={x + (x / length) * 15} y={y + (y / length) * 15}>{AXES[k]}</text>
          </g>
        {/each}
        {#each rings as { k, back } (k)}<path class="line behind" class:quiet={held?.turn && held.k !== k} d={back} />{/each}
        {#each rings as { k, front, back, x, y } (k)}
          <g class="part" class:on={held?.k === k} class:quiet={held?.turn && held.k !== k} role="presentation" data-ring={AXES[k]} onpointerdown={(e) => grab(e, on.i, k)} onpointermove={drag} onlostpointercapture={drop}>
            <path class="grip ring" d={front + back} />
            <path class="edge" d={front} />
            <path class="line" d={front} />
            <text {x} {y}>{AXES[k]}</text>
          </g>
        {/each}
        {#if held?.text}<text class="angle" y={-RING * 1.45}>{held.text}</text>{/if}
      </g>
    </svg>
  {/if}
  {#each shown as { place, i, x, y } (i)}
    {@const name = place.label === 'model' ? 'the model' : place.placed ? place.label : 'this step'}
    <button type="button" class="dot" class:open={i === active} style:translate="{x}px {y}px" aria-label="Place {name}" title="Drag to move {name}{i === active && place.placed ? `, click to ${turning ? 'move along an axis' : 'turn it'}` : ''}"
      onclick={(e) => { if (e.detail) return; if (i === active) wish = !turning; else selected = place.item; }} onpointerdown={(e) => grab(e, i)} onpointermove={drag} onlostpointercapture={drop}></button>
  {/each}
  {#if on?.place.placed}
    <div class="mode" role="group" aria-label="Handles">
      <button type="button" aria-pressed={!turning} onclick={() => (wish = false)}>Move</button>
      <button type="button" aria-pressed={turning} onclick={() => (wish = true)}>Turn</button>
    </div>
  {/if}
</div>

<style>
  .handles { position: absolute; inset: 0; overflow: clip; pointer-events: none; }
  svg { position: absolute; inset: 0; width: 100%; height: 100%; }
  path { fill: none; }
  .part { pointer-events: auto; cursor: grab; touch-action: none; }
  .grip { stroke: transparent; stroke-width: 24; stroke-linecap: round; pointer-events: stroke; }
  .grip.ring { stroke-width: 16; }
  .edge { stroke: var(--color-paper); stroke-width: 6; }
  .line { stroke: var(--color-accent); stroke-width: 2; }
  .behind { opacity: 0.4; }
  .quiet { opacity: 0.2; }
  .tip { fill: var(--color-accent); stroke: var(--color-paper); stroke-width: 2; }
  .part:hover .line, .part.on .line { stroke-width: 4; }
  text { fill: var(--color-ink); stroke: var(--color-paper); stroke-width: 4; paint-order: stroke; font-family: var(--font-body); font-size: var(--text-sm); text-anchor: middle; dominant-baseline: central; user-select: none; }
  .angle { font-size: var(--text-md); font-variant-numeric: tabular-nums; }
  /* The button is larger than what it shows, so a finger finds it. */
  .dot { position: absolute; left: -14px; top: -14px; display: grid; place-items: center; width: 28px; height: 28px; padding: 0; border: 0; border-radius: var(--radius-pill); background: none; pointer-events: auto; cursor: grab; touch-action: none; }
  .dot::before { content: ""; width: 10px; height: 10px; border: 2px solid var(--color-paper); border-radius: var(--radius-pill); background: var(--color-ink); box-shadow: 0 0 0 1px var(--color-ink); }
  .dot.open::before { background: var(--color-accent); box-shadow: 0 0 0 1px var(--color-accent); }
  .dot:hover::before { width: 14px; height: 14px; }
  /* A ring seen from the side runs close to the dot, so the dot gives way. */
  .turning svg { z-index: var(--z-base); pointer-events: none; }
  .turning .dot.open { z-index: var(--z-base); left: -9px; top: -9px; width: 18px; height: 18px; }
  .held, .held .part, .held .dot { cursor: grabbing; }
  .mode { position: absolute; left: var(--space-md); bottom: calc(var(--covered, 0px) + var(--space-md) + 60px); display: flex; pointer-events: auto; font-size: var(--text-sm); }
  .mode button { min-height: 36px; padding: 0 var(--space-md); border: 1px solid var(--color-muted); background: var(--color-paper); color: var(--color-ink-2); font: inherit; cursor: pointer; }
  .mode button:first-child { border-radius: var(--radius-card) 0 0 var(--radius-card); }
  .mode button:last-child { margin-left: -1px; border-radius: 0 var(--radius-card) var(--radius-card) 0; }
  .mode button:hover { background: var(--color-paper-3); }
  .mode button[aria-pressed="true"] { background: var(--color-ink-2); color: var(--color-paper); }
  @media (pointer: coarse) { .dot:not(.turning .open) { left: -22px; top: -22px; width: 44px; height: 44px; } .dot::before { width: 14px; height: 14px; } .grip { stroke-width: 36; } .grip.ring { stroke-width: 26; } .mode button { min-height: 44px; } }
</style>
