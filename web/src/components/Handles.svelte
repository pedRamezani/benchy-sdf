<script lang="ts">
  import { untrack } from 'svelte';
  import { type Camera, type Frame, look, project } from '../lib/camera';
  import { heat, hot } from '../lib/hot.svelte';
  import { facing, guides, lockTo, opAt, opened, placing, places, put, reach, settle, slopes, type Stance, stance, turned, where } from '../lib/handles';
  import { AXES, type Box, count, MAX_OPS, type NumberParam, type Op, params, type Pipe, plan, type Source, type Vec3 } from '../lib/ops';

  /** A dot on every shape that can be moved. The one that is open for editing also gets an arm per axis, or rings to turn it. */
  let { base, pipe, unit, cam, frame, aim, selected = $bindable(), turn = $bindable(), remember, hold, release, onfull }: { base: Box; pipe: Pipe; unit: number; cam: Camera; frame: Frame; aim: Vec3; selected?: Op | Source; turn: boolean; remember: () => void; /** Keep the picture still. */ hold: () => void; release: () => void; onfull: () => void } = $props();

  type Dot = [number, number];
  const ARM = 64, SHORTEST = 14, RING = 62, OUTSIDE = 1.4;
  /** Pixels a pointer moves before a drag starts: enough to tell which way it goes. */
  const START = 6;
  const view = $derived(look(cam, aim, plan(base, pipe).start));
  const all = $derived(places(base, pipe));
  const active = $derived(opened(all, selected));
  // A shape on its own has nothing to be placed against, so it only gets a dot when it is open.
  const shown = $derived(all.map((place, i) => ({ place, i, ...project(view, frame, place.at) })).filter(({ place, i }) => i === active || (place.placed && all.some((p) => p.nested))));
  const on = $derived(shown.find(({ i }) => i === active));
  // The planes the open operation cuts along and the path it runs on, where they end up after the later operations.
  const guide = $derived(guides(base, pipe, selected));
  const outline = (points: Vec3[]) => `M${points.map((q) => { const { x, y } = project(view, frame, q); return `${x.toFixed(1)} ${y.toFixed(1)}`; }).join('L')}`;
  const faces = $derived(guide.faces.map((f) => `${outline(f)}Z`));
  const curves = $derived(guide.curves.map(outline));
  const knobs = $derived(guide.knobs.map(({ label, at }, n) => ({ n, label, ...project(view, frame, at) })));

  const turning = $derived(turn && !!on?.place.placed);
  /** The Move that the arms of the open shape set, if there is one yet, so that they light up its controls and the other way round. */
  const moving = $derived.by(() => {
    if (!on) return;
    const item = on.place.placed ? placing(on.place.pipe).at(-1) : (on.place.item as Op);
    return item?.id === 'translate' ? item : undefined;
  });
  // Opening the line of a rotation asks for rings, that of a Move for arms.
  $effect(() => { const id = (selected as Op | undefined)?.id; if (id === 'rotate') turn = true; else if (id === 'translate') turn = false; });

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
    const was = i === active;
    pull = { from: [e.clientX, e.clientY], was, go: () => false };
    held = { i, k, turn: turning && k !== undefined, moving: false, text: '' };
    if (!was) selected = all[i].item;
  }
  function begin(e: PointerEvent) {
    if (!pull || !held) return;
    remember();
    hold();
    held.moving = true;
    const { i, k, turn: round } = held, [x0, y0] = pull.from, room = MAX_OPS - count(pipe);
    if (!round && k === undefined) {
      // A drag that starts along an arm moves along that arm alone; Shift makes it always.
      const { s } = reachOf(i);
      held.k = lockTo(s, facing(s), [e.clientX - x0, e.clientY - y0], e.shiftKey);
    }
    pull.go = round ? turner(i, k!, room) : mover(i, held.k, room, x0, y0);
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
      if (Math.hypot(e.clientX - pull.from[0], e.clientY - pull.from[1]) < START) return;
      begin(e);
    }
    if (!pull.go(e.clientX, e.clientY)) onfull();
  }
  function drop() {
    if (!held) return;
    const { i, k, moving } = held, tapped = !moving && k === undefined && pull!.was, place = all[i];
    held = pull = undefined;
    if (tapped) turn = !turning;
    if (!moving) return;
    if (place.placed) {
      settle(place.pipe, stance(place.pipe), unit, Infinity, true);
      // The line that was open may have been replaced.
      if (active !== i) selected = place.item;
    }
    release();
  }
  let layer = $state<HTMLElement>();

  /**
   * Dragging a point of a path. The dot moves in the plane that faces the viewer most, leaving out an axis that
   * points almost at the viewer, where a few pixels would be many mm. A tapped point gets an arm per axis it can move along.
   */
  let tug = $state<{ n: number; k?: number; from: Dot; moving: boolean; go: (x: number, y: number) => void }>();
  // One point at a time shows its arms: the one last under the pointer, or the first, so that they are there to be found.
  let picked = $state<number>();
  $effect(() => { void selected; picked = undefined; });
  const armed = $derived(knobs.length ? Math.min(picked ?? 0, knobs.length - 1) : undefined);
  const guided = $derived(guide.knobs.length ? opAt(pipe, guide.trail) : undefined);
  // A control under the pointer in the panel moves the arms to the point it belongs to.
  $effect(() => {
    if (!guided || hot.op !== guided) return;
    const n = guide.knobs.findIndex((k) => k.keys.some((key) => key && hot.keys.includes(key)));
    if (n >= 0) untrack(() => (picked = n));
  });
  /** The values a point, or one of its arms, sets. */
  const keysOf = (n: number, k?: number) => (guide.knobs[n]?.keys ?? []).filter((key, a) => key && (k === undefined || a === k)) as string[];
  function grabKnob(e: PointerEvent & { currentTarget: Element }, n: number, k?: number) {
    if (e.button || held || tug) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    tug = { n, k, from: [e.clientX, e.clientY], moving: false, go: () => {} };
  }
  function pullKnob(e: PointerEvent) {
    if (!tug) return;
    if (!tug.moving) {
      if (Math.hypot(e.clientX - tug.from[0], e.clientY - tug.from[1]) < START) return;
      remember();
      hold();
      tug.moving = true;
      if (tug.k === undefined) {
        const { keys, s, long } = knobShow(tug.n), seen = [0, 1, 2].filter((a) => keys[a] && (Math.hypot(...s[a]) / long) * ARM > SHORTEST);
        tug.k = lockTo(s, seen.length < 3 ? seen : facing(s), [e.clientX - tug.from[0], e.clientY - tug.from[1]], e.shiftKey);
      }
      tug.go = knobMover(tug.n, tug.k, ...tug.from);
      heat(guided, keysOf(tug.n, tug.k));
    }
    tug.go(e.clientX, e.clientY);
  }
  function dropKnob() {
    if (!tug) return;
    const { moving, n } = tug;
    tug = undefined;
    heat();
    if (moving) release();
    else picked = n;
  }
  /** An angle that goes all the way round: a drag carries on past 360° instead of stopping, and the control gets it wrapped. */
  const turns = (p: NumberParam) => p.unit === '°' && p.min === 0 && p.max === 360;
  /**
   * Arrow keys on a focused point: left and right change its first value, up and down its last, Page Up and Page Down
   * the middle one of three. One step of the control, ten with Shift.
   */
  function nudge(e: KeyboardEvent, n: number) {
    const keys = keysOf(n), by: Record<string, [number, number]> = { ArrowRight: [0, 1], ArrowLeft: [0, -1], ArrowUp: [keys.length - 1, 1], ArrowDown: [keys.length - 1, -1], PageUp: [1, 1], PageDown: [1, -1] };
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
  /** Where point `n` would be on the screen for other values, tried on a copy so that the shape only changes once they are rounded. */
  function knobShow(n: number) {
    const { trail, knobs: all } = guide, keys = all[n].keys, op = opAt(pipe, trail), ranges = params(op.id, unit) as NumberParam[];
    const still = $state.snapshot(pipe) as Pipe, copy = opAt(still, trail), at = view, size = { ...frame };
    const show = (v: Vec3): Dot => {
      keys.forEach((k, a) => { if (k) copy.values[k] = v[a]; });
      const { x, y } = project(at, size, guides(base, still, copy).knobs[n].at);
      return [x, y];
    };
    const v = keys.map((k) => (k ? Number(op.values[k]) : 0)) as Vec3, raw = slopes(show, v, 0.01 * unit);
    // Pixels per mm the point travels, not per unit of the value, so that a value in degrees compares with one in mm.
    const where = (w: Vec3) => { keys.forEach((k, a) => { if (k) copy.values[k] = w[a]; }); return guides(base, still, copy).knobs[n].at; }, h = 0.01 * unit, here = where(v);
    const s = raw.map((d, a) => {
      const moved = Math.hypot(...where(v.map((x, i) => (i === a ? x + h : x)) as Vec3).map((x, i) => x - here[i])) / h;
      return moved > 1e-9 ? (d.map((c) => c / moved) as Dot) : ([0, 0] as Dot);
    });
    return { keys, op, show, v, s, long: Math.max(...s.map((d) => Math.hypot(...d)), 1e-9), range: (a: number) => ranges.find((p) => p.key === keys[a])! };
  }
  const knobArms = $derived.by(() => {
    if (armed === undefined || !guide.knobs[armed]) return [];
    const { keys, s, long } = knobShow(armed), { x: cx, y: cy } = project(view, frame, guide.knobs[armed].at);
    const names = guide.knobs[armed].names;
    return s.map(([x, y], k) => ({ k, x: (x / long) * ARM, y: (y / long) * ARM, length: (Math.hypot(x, y) / long) * ARM, cx, cy, name: names?.[k] ?? AXES[k] }))
      .filter((a) => keys[a.k] && a.length > SHORTEST);
  });
  function knobMover(n: number, k: number | undefined, x0: number, y0: number) {
    const { keys, op, show, s, long, range } = knobShow(n);
    let { v } = knobShow(n);
    const seen = [0, 1, 2].filter((a) => keys[a] && (Math.hypot(...s[a]) / long) * ARM > SHORTEST);
    const free = k !== undefined ? [k] : seen.length < 3 ? seen : facing(s), from = show(v);
    return (x: number, y: number) => {
      v = reach(show, v, free, [from[0] + x - x0, from[1] + y - y0], (a, i) => (turns(range(i)) ? a : Math.min(range(i).max, Math.max(range(i).min, a))), 0.01 * unit);
      for (const a of free) {
        const { step } = range(a), w = turns(range(a)) ? ((v[a] % 360) + 360) % 360 : v[a];
        op.values[keys[a]!] = Number((Math.round(w / step) * step).toPrecision(9)) % (turns(range(a)) ? 360 : Infinity) || 0;
      }
    };
  }
</script>

<div class="handles" class:held={held || tug?.moving} class:turning bind:this={layer}>
  {#if faces.length || curves.length}
    <svg class="guides" aria-hidden="true">
      {#each faces as d, n (n)}<path class="face" {d} />{/each}
      {#each curves as d, n (n)}<path class="edge" {d} /><path class="line" {d} />{/each}
    </svg>
  {/if}
  {#if armed !== undefined && knobArms.length}
    <svg aria-hidden="true">
      {#each knobArms as { k, x, y, length, cx, cy, name } (k)}
        <g transform="translate({cx} {cy})">
          <g class="part" class:on={tug?.k === k || (!tug && hot.op === guided && hot.keys.length === 1 && keysOf(armed!, k)[0] === hot.keys[0])} role="presentation" data-knob-arm={AXES[k]}
            onpointerdown={(e) => grabKnob(e, armed!, k)} onpointermove={pullKnob} onlostpointercapture={dropKnob} onpointerenter={() => !tug && heat(guided, keysOf(armed!, k))} onpointerleave={() => !tug && heat()}>
            <path class="grip" d="M0 0L{x} {y}" />
            <path class="edge" d="M0 0L{x} {y}" />
            <path class="line" d="M0 0L{x} {y}" />
            <circle class="tip" cx={x} cy={y} r="5" />
            <text x={x + (x / length) * (name.length > 1 ? 12 + name.length * 3.5 : 15)} y={y + (y / length) * 15}>{name}</text>
          </g>
        </g>
      {/each}
    </svg>
  {/if}
  {#if on}
    <svg aria-hidden="true">
      <g transform="translate({on.x} {on.y})">
        {#each arms as { k, x, y, length } (k)}
          <g class="part" class:on={held?.k === k || (!held && !!moving && hot.op === moving && hot.keys.includes(AXES[k]))} role="presentation" data-arm={AXES[k]}
            onpointerdown={(e) => grab(e, on.i, k)} onpointermove={drag} onlostpointercapture={drop} onpointerenter={() => !held && heat(moving, [AXES[k]])} onpointerleave={() => !held && heat()}>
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
      onclick={(e) => { if (e.detail) return; if (i === active) turn = !turning; else selected = place.item; }} onpointerdown={(e) => grab(e, i)} onpointermove={drag} onlostpointercapture={drop}></button>
  {/each}
  {#each knobs as { n, label, x, y } (n)}
    <button type="button" class="dot open" data-knob={n} style:translate="{x}px {y}px" aria-label="Move {label}" aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown" title="Drag to move {label}, or use the arrow keys"
      onkeydown={(e) => nudge(e, n)} onfocus={() => { picked = n; heat(guided, keysOf(n)); }} onblur={() => heat()} onpointerdown={(e) => grabKnob(e, n)} onpointermove={pullKnob} onlostpointercapture={dropKnob}
      onpointerenter={() => { if (tug) return; picked = n; heat(guided, keysOf(n)); }} onpointerleave={() => !tug && heat()}></button>
  {/each}
</div>

<style>
  /* Browsers ignore touch-action on the parts of an SVG, and a phone then takes a drag for scrolling. */
  .handles { position: absolute; inset: 0; overflow: clip; pointer-events: none; touch-action: none; }
  svg { position: absolute; inset: 0; width: 100%; height: 100%; }
  path { fill: none; }
  /* Under the arms and dots, and nothing to grab. */
  .guides { pointer-events: none; }
  .face { fill: var(--color-accent); fill-opacity: 0.12; stroke: var(--color-accent); stroke-width: 1.5; stroke-linejoin: round; }
  .part { pointer-events: auto; cursor: grab; }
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
  @media (pointer: coarse) { .dot:not(.turning .open) { left: -22px; top: -22px; width: 44px; height: 44px; } .dot::before { width: 14px; height: 14px; } .grip { stroke-width: 36; } .grip.ring { stroke-width: 26; } }
</style>
