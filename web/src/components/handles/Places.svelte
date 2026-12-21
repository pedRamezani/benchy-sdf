<script lang="ts">
  import { type Frame, project, type View } from '../../lib/camera';
  import { type Dot, facing, lockTo, opened, placing, places, put, reach, settle, slopes, stance, turned, where } from '../../lib/handles';
  import { across, armsOf, longest, OUTSIDE, ring, RING, snap, START } from '../../lib/handles/screen';
  import { heat, hot } from '../../lib/hot.svelte';
  import { AXES, type Box, count, MAX_OPS, type NumberParam, type Op, params, type Pipe, type Source, type Vec3 } from '../../lib/ops';
  import Arm from './Arm.svelte';

  /**
   * A dot on every shape that can be moved, and on the Move that is open. The open one also gets an arm per axis, or
   * rings to turn it; tapping its dot switches between the two.
   */
  let { base, pipe, unit, view, frame, layer, selected = $bindable(), turn = $bindable(), busy = $bindable(false), remember, hold, release, onfull }: {
    base: Box; pipe: Pipe; unit: number; view: View; frame: Frame; layer?: HTMLElement; selected?: Op | Source; turn: boolean;
    /** While a dot is held. */ busy?: boolean; remember: () => void; hold: () => void; release: () => void; onfull: () => void;
  } = $props();

  const all = $derived(places(base, pipe));
  const active = $derived(opened(all, selected));
  // A shape on its own has nothing to be placed against, so it only gets a dot when it is open.
  const shown = $derived(all.map((place, i) => ({ place, i, ...project(view, frame, place.at) })).filter(({ place, i }) => i === active || (place.placed && all.some((p) => p.nested))));
  const on = $derived(shown.find(({ i }) => i === active));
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
    const still = $state.snapshot(pipe), at = view, size = { ...frame };
    return (v: Vec3): Dot => { put(places(base, still)[i], v, unit); const { x, y } = project(at, size, places(base, still)[i].at); return [x, y]; };
  }
  /** Pixels per mm along each axis, and the largest of them. */
  const reachOf = (i: number) => { const s = slopes(shower(i), where(all[i]), 0.01 * unit); return { s, long: longest(s) }; };
  const scale = $derived(on && reachOf(on.i));
  const arms = $derived(!on || !scale || turning ? [] : armsOf(scale.s, scale.long));
  const rings = $derived(!on || !scale || !turning ? [] : AXES.map((_, k) => ring(k, scale.s, scale.long, view.back)));

  let held = $state<{ i: number; k?: number; turn: boolean; moving: boolean; text: string }>();
  $effect(() => { busy = !!held; });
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
      return put(all[i], v.map((a, n) => (free.includes(n) ? snap(a, ranges[n]) : first[n])) as Vec3, unit, room);
    };
  }
  function turner(i: number, k: number, room: number) {
    const { s, long } = reachOf(i), [a, b] = across(k).map((n) => s[n].map((d) => (d / long) * RING)), det = a[0] * b[1] - a[1] * b[0];
    const { x: cx, y: cy } = project(view, frame, all[i].at), box = layer!.getBoundingClientRect(), first = $state.snapshot(stance(all[i].pipe)), hub = all[i].hub;
    // Where on the ring the pointer is. A ring seen from its edge has no inside, so there the way along it counts.
    const flat = Math.abs(det) < 0.25 * RING * RING;
    const spot = (x: number, y: number) => { const p = x - box.left - cx, q = y - box.top - cy; return { c: (p * b[1] - q * b[0]) / det, d: (a[0] * q - a[1] * p) / det, p, q }; };
    const at0 = spot(...pull!.from), front = Math.atan2(view.back[across(k)[1]], view.back[across(k)[0]]);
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
  /** After a change: drops the lines that do nothing, and opens the line that was replaced again. */
  function tidy(i: number) {
    const place = all[i];
    if (!place.placed) return;
    settle(place.pipe, stance(place.pipe), unit, Infinity, true);
    if (active !== i) selected = place.item;
  }
  function drop() {
    if (!held) return;
    const { i, k, moving } = held, tapped = !moving && k === undefined && pull!.was;
    held = pull = undefined;
    if (tapped) turn = !turning;
    if (!moving) return;
    tidy(i);
    release();
  }

  /** One change from the keyboard to place `i`, which opens it if it was not. */
  function keyed(e: KeyboardEvent, i: number, change: (room: number) => boolean) {
    e.preventDefault();
    remember();
    hold();
    if (i !== active) selected = all[i].item;
    if (!change(MAX_OPS - count(pipe))) { onfull(); return; }
    tidy(i);
  }
  const plain = (e: KeyboardEvent) => !held && !e.metaKey && !e.ctrlKey && !e.altKey;
  /**
   * Arrow keys on a dot, as on the dots of an operation: left and right move it along x, up and down along z, Page Up
   * and Page Down along y. One step of Move, ten with Shift.
   */
  function nudge(e: KeyboardEvent, i: number) {
    const by: Partial<Record<string, [number, number]>> = { ArrowRight: [0, 1], ArrowLeft: [0, -1], ArrowUp: [2, 1], ArrowDown: [2, -1], PageUp: [1, 1], PageDown: [1, -1] };
    const go = by[e.key];
    if (!go || !plain(e)) return;
    const [k, sign] = go, p = params('translate', unit).find((q) => q.key === AXES[k]) as NumberParam;
    keyed(e, i, (room) => {
      const v = where(all[i]);
      v[k] = snap(Math.min(p.max, Math.max(p.min, v[k] + sign * p.step * (e.shiftKey ? 10 : 1))), p);
      return put(all[i], v, unit, room);
    });
  }
  /** How far the open shape is turned about an axis, in all. */
  const degrees = (k: number) => (on ? Math.round(stance(on.place.pipe).turns.filter((t) => t.axis === AXES[k]).reduce((a, t) => a + t.degrees, 0) * 10) / 10 : 0);
  /** Arrow keys on a ring turn about its axis to the next whole degree, or the next 15° with Shift. */
  function spin(e: KeyboardEvent, k: number) {
    const dir = ({ ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 } as Partial<Record<string, number>>)[e.key];
    if (!dir || !on || !plain(e)) return;
    const { i } = on, place = all[i], first = stance(place.pipe), step = e.shiftKey ? 15 : 1;
    const had = first.turns.at(-1)?.axis === AXES[k] ? first.turns.at(-1)!.degrees : 0;
    const to = dir > 0 ? (Math.floor(had / step + 1e-9) + 1) * step : (Math.ceil(had / step - 1e-9) - 1) * step;
    keyed(e, i, (room) => settle(place.pipe, turned(first, place.hub, AXES[k], to - had, 0.5 * unit), unit, room));
  }
  /** The ring that has the focus, which shows its angle and quiets the others. */
  let ringed = $state<number>();
  const quiet = (k: number) => (held?.turn ? held.k !== k : ringed !== undefined && !held && ringed !== k);
</script>

<!-- The dots come first, so that the rings of the open one follow it in the tab order. Only that one is a tab stop. -->
{#each shown as { place, i, x, y } (i)}
  {@const name = place.label === 'model' ? 'the model' : place.placed ? place.label : 'this step'}
  <button type="button" class="dot" class:open={i === active} class:turning={turning && i === active} style:translate="{x}px {y}px" tabindex={i === active ? 0 : -1} aria-label="Place {name}" aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown PageUp PageDown"
    title="Drag to move {name}, or use the arrow keys{i === active && place.placed ? `; click to ${turning ? 'move along an axis' : 'turn it'}` : ''}"
    onclick={(e) => { if (e.detail) return; if (i === active) turn = !turning; else selected = place.item; }} onkeydown={(e) => nudge(e, i)} onpointerdown={(e) => grab(e, i)} onpointermove={drag} onlostpointercapture={drop}></button>
{/each}
{#if on}
  <svg class:turning aria-hidden={!turning}>
    <g transform="translate({on.x} {on.y})">
      {#each arms as { k, x, y, length } (k)}
        <Arm {x} {y} {length} name={AXES[k]} on={held?.k === k || (!held && !!moving && hot.op === moving && hot.keys.includes(AXES[k]))} data-arm={AXES[k]}
          onpointerdown={(e) => grab(e, on.i, k)} onpointermove={drag} onlostpointercapture={drop} onpointerenter={() => !held && heat(moving, [AXES[k]])} onpointerleave={() => !held && heat()} />
      {/each}
      {#each rings as { k, back } (k)}<path class="line behind" class:quiet={quiet(k)} d={back} aria-hidden="true" />{/each}
      {#each rings as { k, front, back, x, y } (k)}
        {@const turnedBy = degrees(k)}
        <g class="part" class:on={held?.k === k || ringed === k} class:quiet={quiet(k)} role="slider" tabindex="0" aria-label="Turn about {AXES[k]}" aria-valuemin={-180} aria-valuemax={180} aria-valuenow={turnedBy} aria-valuetext="{turnedBy}°"
          aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown" data-ring={AXES[k]}
          onpointerdown={(e) => grab(e, on.i, k)} onpointermove={drag} onlostpointercapture={drop} onkeydown={(e) => spin(e, k)} onfocus={() => (ringed = k)} onblur={() => (ringed = undefined)}>
          <path class="grip ring" d={front + back} />
          <path class="edge" d={front} />
          <path class="line" d={front} />
          <text {x} {y} aria-hidden="true">{AXES[k]}</text>
        </g>
      {/each}
      {#if held?.text || (ringed !== undefined && !held)}<text class="angle" y={-RING * 1.45} aria-hidden="true">{held?.text || `${degrees(ringed!)}°`}</text>{/if}
    </g>
  </svg>
{/if}

<style>
  .behind { opacity: 0.4; }
  .quiet { opacity: 0.2; }
  .grip.ring { stroke-width: 16; }
  /* The focus shows as the ring itself standing out, like one that is held. */
  .part:focus-visible { outline: none; }
  .angle { font-size: var(--text-md); font-variant-numeric: tabular-nums; }
  /* A ring seen from the side runs close to the dot, so the dot gives way. */
  svg.turning { z-index: var(--z-base); pointer-events: none; }
  .dot.turning { z-index: var(--z-raised); left: -9px; top: -9px; width: 18px; height: 18px; }
  @media (pointer: coarse) { .grip.ring { stroke-width: 26; } }
</style>
