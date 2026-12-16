<script lang="ts">
  import { onMount } from 'svelte';
  import { cubicOut } from 'svelte/easing';
  import { Tween } from 'svelte/motion';
  import Program from './components/Program.svelte';
  import Select from './components/Select.svelte';
  import Viewport from './components/Viewport.svelte';
  import { type FieldData, load } from './lib/data';
  import { FINE, type Stats } from './lib/mesher';
  import type { Ask } from './lib/mesher.worker';
  import MeshWorker from './lib/mesher.worker?worker&inline';
  import { opened, places } from './lib/handles';
  import { open, type Opened } from './lib/open';
  import Icon from './components/Icon.svelte';
  import { AXES, type Box, MAX_OPS, MODEL, type Model, type Op, type Pipe, python, resize, type Source, stem } from './lib/ops';
  import { Renderer, type Slice } from './lib/renderer';
  import { save } from './lib/save';
  import { decode, encode, EXAMPLES, type Shape } from './lib/share';

  /** g/cm³, the density SDF.mass() assumes. */
  const PLA = 1.24;
  let canvas = $state<HTMLCanvasElement>();
  let renderer = $state.raw<Renderer>();
  let boat = $state.raw<FieldData>();
  // The person's own model, while one is open. It is never uploaded and is not part of the URL.
  let own = $state.raw<Opened>();
  const unit = $derived(own?.data.unit ?? 1);
  const linked = decode(location.hash);
  let model = $state<Model>(linked.model);
  let pipe = $state<Pipe>({ source: linked.source, ops: linked.ops });
  const base = $derived<Box>((own ? own.data.variants.original : boat?.variants[model])?.bounds ?? { lo: [-29.18, -15.5, 0], hi: [30.83, 15.5, 48] });
  // The line of code that is open for editing, which is also what has arms in the preview.
  let selected = $state<Op | Source>();
  let turn = $state(false);
  const placeable = $derived.by(() => { const all = places(base, pipe); return all[opened(all, selected)]?.placed; });
  let slice = $state<Slice>({ on: false, axis: 1, at: 0 });
  let failed = $state('');
  let history = $state.raw<string[]>([]);
  let busy = $state(0);
  let note = $state('');
  let copied = $state('');

  let stage = 'loading the distance field';
  function fail(e: unknown) {
    const gpu = renderer?.device;
    failed = `${stage}: ${e instanceof Error ? e.message : String(e)}${gpu ? `. GPU: ${gpu}` : ''}`;
  }
  async function begin() {
    failed = '';
    try {
      boat ??= await load();
      stage = 'sending it to the GPU';
      renderer = new Renderer(canvas!, own?.data ?? boat);
      stage = 'drawing';
      if (import.meta.env.DEV) (window as any).benchy = { renderer };
    } catch (e) { fail(e); }
  }
  onMount(() => {
    begin();
    const lost = (e: Event) => { e.preventDefault(); fail('the browser took the GPU away'); renderer = undefined; };
    canvas!.addEventListener('webglcontextlost', lost);
    canvas!.addEventListener('webglcontextrestored', begin);
  });

  // On an upright screen the boat fills it and the operations sit in a sheet that pulls up from the bottom.
  const HEAD = 72, TOP = 72;
  let width = $state(innerWidth), height = $state(innerHeight);
  const phone = $derived(width <= 960 && height > width);
  // Finer detail takes longer and more memory: phones start one step coarser.
  let picked = $state<number>();
  const detail = $derived(picked ?? (phone ? 0.2 : 0.1));
  const stops = $derived([HEAD, Math.round(height * 0.5), height - TOP]);
  let stop = $state(0);
  const shown = new Tween(HEAD, { duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 240, easing: cubicOut });
  $effect(() => { shown.target = stops[stop]; });
  let grab: { y: number; from: number; at: number; speed: number; moved: boolean } | undefined;
  function grabbed(e: PointerEvent & { currentTarget: HTMLElement }) {
    if (!phone) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    grab = { y: e.clientY, from: shown.current, at: e.timeStamp, speed: 0, moved: false };
  }
  function dragged(e: PointerEvent) {
    if (!grab || (!grab.moved && Math.abs(e.clientY - grab.y) < 6)) return;
    const to = Math.min(stops[2], Math.max(HEAD, grab.from + grab.y - e.clientY));
    grab.speed = (to - shown.current) / Math.max(1, e.timeStamp - grab.at);
    grab.at = e.timeStamp; grab.moved = true;
    shown.set(to, { duration: 0 });
  }
  function dropped() {
    if (!grab) return;
    if (grab.moved) {
      // Where a flick would end up, then the nearest stop.
      const aim = shown.current + grab.speed * 180, away = stops.map((s) => Math.abs(s - aim));
      stop = away.indexOf(Math.min(...away));
      shown.target = stops[stop];
    } else stop = stop === 1 ? 0 : 1;
    grab = undefined;
  }
  const covered = $derived(phone ? Math.min(shown.current, stops[1]) : 0);

  const FIELD = 'input[type=number]';
  // Inside another page the keyboard can take its height from this one, which must not pass for a screen lying on its side.
  function sized() {
    if (!phone || innerWidth !== width || !document.activeElement?.matches(FIELD)) height = innerHeight;
    width = innerWidth;
  }
  // Every number field goes to the same spot at the top of the sheet, so what the browser did to show the first one
  // above the keyboard also fits the next. Again a little later, as the browser may scroll while the keyboard opens.
  function focused(e: FocusEvent & { currentTarget: HTMLElement }) {
    const field = e.target as HTMLElement, sheet = e.currentTarget;
    if (!phone || !field.matches(FIELD)) return;
    const place = () => { if (document.activeElement === field) sheet.scrollBy({ top: field.getBoundingClientRect().top - sheet.getBoundingClientRect().top - 12, behavior: 'instant' }); };
    place();
    for (const ms of [120, 400]) setTimeout(place, ms);
  }

  // Elsewhere the two sit side by side and the line between them can be dragged.
  const PANEL = 432, LEAST = 320, KEPT = 'benchysdf-panel';
  let wish = $state(PANEL);
  const most = $derived(Math.max(LEAST, width - 360));
  const panel = $derived(Math.round(Math.min(most, Math.max(LEAST, wish))));
  // Storage can be off, for example inside another page. Then the width just is not remembered.
  try { wish = Number(localStorage.getItem(KEPT)) || PANEL; } catch { /* keep the default */ }
  function widen(to: number) {
    wish = Math.min(most, Math.max(LEAST, to));
    try { localStorage.setItem(KEPT, String(wish)); } catch { /* not remembered */ }
  }
  let pull = $state<number>();
  function pulled(e: KeyboardEvent) {
    const to: Record<string, number> = { ArrowLeft: panel + 24, ArrowRight: panel - 24, Home: LEAST, End: most, Enter: PANEL };
    if (e.key in to) { e.preventDefault(); widen(to[e.key]); }
  }

  // The URL always describes the shape on screen.
  $effect(() => {
    if (own) return;
    const hash = encode({ model, ...pipe });
    if (hash !== location.hash) window.history.replaceState(null, '', hash || location.pathname + location.search);
  });

  function show({ model: m, ...rest }: Shape) { model = m; pipe = rest; }
  const bare = (): Pipe => ({ source: MODEL, ops: [] });
  function remember() {
    const now = encode({ model, ...pipe });
    if (history.at(-1) !== now) history = [...history.slice(-99), now];
  }
  // What undo took back, next one first. It only counts while the shape is still the one undo left behind.
  let undone = $state.raw<{ at: string; list: string[] }>({ at: '', list: [] });
  const ahead = $derived(undone.list.length && undone.at === encode({ model, ...pipe }) ? undone.list : []);
  const items = (p: Pipe): (Op | Source)[] => [p.source, ...p.ops.flatMap((op) => [op, ...(op.other ? items(op.other) : [])])];
  function restore(hash: string) {
    const open = items(pipe).findIndex((x) => x === selected), many = items(pipe).length;
    show(decode(hash, unit));
    // Keep the same line open if there still is one.
    const now = items(pipe);
    selected = open < 0 ? undefined : now.length === many ? now[open] : now[Math.min(open, now.length - 1)];
  }
  function undo() {
    const now = encode({ model, ...pipe }), back = [...history], list = [now, ...ahead];
    while (back.at(-1) === now) back.pop();
    const last = back.pop();
    history = back;
    if (last === undefined) return;
    restore(last);
    undone = { at: encode({ model, ...pipe }), list };
  }
  function redo() {
    const [next, ...list] = ahead;
    if (!next) return;
    history = [...history, encode({ model, ...pipe })];
    restore(next);
    undone = { at: encode({ model, ...pipe }), list };
  }
  // Which example the shape is right now; undefined once they were changed. Follows undo and links too.
  const same = (a: Pipe, b: Pipe) => encode({ model: 'original', ...a }) === encode({ model: 'original', ...b });
  const loaded = $derived(same(pipe, bare()) ? '' : Object.keys(EXAMPLES).find((name) => same(resize(EXAMPLES[name], unit), pipe)));
  function example(name: string) { remember(); pipe = resize(EXAMPLES[name] ?? bare(), unit); }

  let opening = $state<number>();
  // The boat as it was, for the way back.
  let parked: Shape | undefined;
  // A file that is an open surface, which a skin could close.
  let unclosed = $state<File>(), wrapping = $state(false);
  async function openFile(file: File, wrap = false) {
    if (!renderer || opening !== undefined || busy) return;
    opening = 0; note = ''; unclosed = undefined; wrapping = wrap;
    try {
      const got = await open(file, matchMedia('(pointer: coarse)').matches, (t) => (opening = t), wrap);
      if (!own) parked = { model, ...($state.snapshot(pipe) as Pipe) };
      renderer.load(got.data);
      own = got; pipe = bare(); history = []; slice = { ...slice, at: 0 };
      const { info, seconds } = got, size = info.hi.map((x, i) => Number((x - info.lo[i]).toPrecision(3))).join(' × ');
      const fixed = info.wrapped ? `closed with a ${info.wrapped} mm skin` : [info.holes && `${info.holes} ${info.holes > 1 ? 'holes' : 'hole'} closed`, info.flipped && 'flipped triangles turned'].filter(Boolean).join(', ');
      note = `${size} mm, ${info.triangles.toLocaleString('en')} triangles${fixed && `, ${fixed}`}, read in ${seconds.toFixed(1)} s`;
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      note = `${file.name} could not be opened: ${why}.`;
      if (!wrap && why.includes('open surface')) unclosed = file;
    }
    opening = undefined; wrapping = false;
  }
  function closeFile() {
    if (!own || !boat) return;
    renderer?.load(boat);
    own = undefined; note = ''; history = []; slice = { ...slice, at: 0 };
    show(parked ?? { model: 'original', ...bare() });
  }
  function keys(e: KeyboardEvent) {
    if (!(e.metaKey || e.ctrlKey) || (e.target as HTMLElement).matches('input[type=number]')) return;
    const key = e.key.toLowerCase(), act = key === 'z' ? (e.shiftKey ? redo : undo) : key === 'y' && !e.shiftKey ? redo : undefined;
    if (act) { e.preventDefault(); act(); }
  }
  async function copy() {
    try { await navigator.clipboard.writeText(python(base, pipe, model, own?.name, own?.info.wrapped)); copied = 'Copied'; }
    catch { copied = 'The browser blocked copying'; }
    setTimeout(() => (copied = ''), 2000);
  }

  async function download() {
    if (!renderer || busy) return;
    busy = 0.01; note = '';
    try {
      // A coarse grid finds where the surface is, finer blocks there find its crossings, and the field's slope at
      // each crossing makes sharp edges come out sharp. Last the worker merges triangles where that changes the
      // surface by less than a tenth of the detail, which flat and gently curved parts allow most.
      const shape = $state.snapshot(pipe) as Pipe, voxel = detail * unit, w = new MeshWorker();
      const ask = <T,>(message: Ask, transfer: Transferable[]) => new Promise<T>((ok, no) => {
        w.onmessage = (e) => (e.data.error ? no(new Error(e.data.error)) : ok(e.data));
        w.onerror = (e) => no(new Error(e.message));
        w.postMessage(message, transfer);
      });
      let result: { file: ArrayBuffer; stats: Stats };
      try {
        renderer.use(model);
        const coarse = await renderer.grid(shape, voxel * FINE, (t) => (busy = t * 0.1));
        const { origins } = await ask<{ origins: Float32Array }>({ coarse }, [coarse.values.buffer]);
        renderer.use(model);
        const values = await renderer.blocks(shape, origins, voxel, (t) => (busy = 0.1 + t * 0.4));
        const { points } = await ask<{ points: Float32Array }>({ values }, [values.buffer]);
        renderer.use(model);
        const probes = await renderer.probe(shape, points, voxel * 0.02, (t) => (busy = 0.55 + t * 0.3));
        busy = 0.9;
        result = await ask({ probes, tolerance: voxel * 0.1 }, [probes.buffer]);
      } finally { w.terminate(); }
      const { file, stats } = result;
      if (!stats.triangles) throw new Error('nothing is left of the shape');
      await save(`${stem(pipe.source, own?.name)}.stl`, new Blob([file], { type: 'model/stl' }));
      note = `${stats.size.map((x) => x.toFixed(1)).join(' × ')} mm, ${(stats.volume / 1000).toFixed(2)} cm³, ${(stats.volume * PLA / 1000).toFixed(1)} g in PLA, centre of mass at (${stats.center.map((x) => (x + 0).toFixed(1).replace(/^-0\.0$/, '0.0')).join(', ')}) mm, ${stats.triangles.toLocaleString('en')} triangles`;
    } catch (e) { note = `Export failed: ${e instanceof Error ? e.message : e}`; }
    busy = 0;
  }
</script>

<svelte:window onkeydown={keys} onhashchange={() => { closeFile(); show(decode(location.hash)); }} ondragover={(e) => e.preventDefault()} ondrop={(e) => { e.preventDefault(); const f = e.dataTransfer?.files[0]; if (f) openFile(f); }} onresize={sized} />

{#snippet examples()}
  <Select label="Example" value={loaded} shown="Custom" options={[{ value: '', label: 'None' }, ...Object.keys(EXAMPLES).map((name) => ({ value: name, label: name }))]} onchange={example} />
{/snippet}
{#snippet details()}
  <Select label="Detail" value={detail} options={[0.3, 0.2, 0.1].map((mm) => ({ value: mm, label: `${Number((mm * unit).toPrecision(3))} mm` }))} onchange={(mm) => (picked = mm)} />
{/snippet}

<div class="shell" class:phone style:--tall="{height}px" style:--shown="min({shown.current}px, 100dvh)" style:--full="{stops[2]}px" style:--head="{HEAD}px" style:--covered="{covered}px" style:--panel="{panel}px">
  <header>
    <h1>Benchy SDF</h1>
    {#if !phone}{@render examples()}{/if}
    <div class="back">
      <button type="button" class="btn" aria-label="Undo" title="Undo" disabled={!history.length} onclick={undo}><Icon name="undo" /></button>
      <button type="button" class="btn" aria-label="Redo" title="Redo" disabled={!ahead.length} onclick={redo}><Icon name="redo" /></button>
    </div>
    <div class="export">
      {#if !phone}{@render details()}{/if}
      <button type="button" class="btn btn--primary" aria-busy={busy > 0} disabled={!renderer} onclick={download}>
        {#if !busy}<Icon name="download" />{/if}{busy ? `Meshing ${Math.round(busy * 100)}%` : 'Download STL'}
      </button>
    </div>
  </header>

  <main>
    <section class="stage" aria-label="Preview">
      <Viewport {renderer} subject={own} {model} {pipe} {slice} {covered} {base} {unit} bind:selected bind:turn {remember} onfail={fail} onfull={() => (note = `A shape can have ${MAX_OPS} operations, and placing this would need one more.`)} bind:canvas />
      {#if failed}
        <p class="state" role="alert">The preview stopped while {failed}. The Python on this page still works.</p>
      {:else if !renderer}
        <p class="state" role="status">Unpacking the distance field</p>
      {/if}
      <div class="note">
        <p role="status">{opening === undefined ? note : opening ? `Measuring the distance field, ${Math.round(opening * 100)}%` : wrapping ? 'Closing it with a skin, which takes a few seconds' : 'Reading the file'}</p>
        {#if unclosed && opening === undefined}
          <!-- Walls get thicker, so it is offered, never done unasked. -->
          <button type="button" class="btn" onclick={() => unclosed && openFile(unclosed, true)}>Close it with a thin skin</button>
        {/if}
      </div>
      <div class="tools" inert={phone && stop === 2}>
        <div class="slice ticks" class:on={slice.on}>
          <label class="toggle"><input type="checkbox" name="slice" bind:checked={slice.on} />Slice</label>
          {#if slice.on}
            <Select label="Across" hideLabel value={slice.axis} options={AXES.map((axis, i) => ({ value: i, label: axis }))} onchange={(i) => (slice.axis = i)} />
            <input type="range" name="slice-at" aria-label="Slice position in mm" min={-60 * unit} max={90 * unit} step={0.1 * unit} bind:value={slice.at} />
            <output>{slice.at.toFixed(1)} mm</output>
          {/if}
        </div>
        {#if placeable}
          <div class="mode" role="group" aria-label="Handles">
            <button type="button" aria-pressed={!turn} onclick={() => (turn = false)}><Icon name="move" />Move</button>
            <button type="button" aria-pressed={turn} onclick={() => (turn = true)}><Icon name="turn" />Turn</button>
          </div>
        {/if}
      </div>
    </section>

    {#if !phone}
      <!-- A separator that can be moved is a control; Svelte's rules only know the static kind. -->
      <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
      <div
        class="divider" class:held={pull !== undefined} role="separator" tabindex="0" aria-orientation="vertical" aria-label="Width of the Python panel" aria-valuenow={panel} aria-valuemin={LEAST} aria-valuemax={most} title="Drag to resize, double-click to reset"
        onpointerdown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); pull = panel + e.clientX; }}
        onpointermove={(e) => { if (pull !== undefined) widen(pull - e.clientX); }}
        onlostpointercapture={() => (pull = undefined)}
        ondblclick={() => widen(PANEL)}
        onkeydown={pulled}
      ></div>
    {/if}

    <section class="panel" aria-label="Operations">
      <div class="head">
        {#if phone}
          <h2><button type="button" class="grip" aria-expanded={stop > 0} onpointerdown={grabbed} onpointermove={dragged} onpointerup={dropped} onpointercancel={dropped} onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); stop = stop ? 0 : 1; } }}>Operations</button></h2>
        {:else}
          <h2>Python</h2>
        {/if}
        <button type="button" class="btn" onclick={copy}><Icon name={copied === 'Copied' ? 'check' : 'copy'} />{copied || 'Copy Python'}</button>
      </div>
      <div class="scroll" inert={phone && stop === 0} onfocusin={focused}>
        {#if phone}<div class="choices">{@render examples()}{@render details()}</div>{/if}
        <Program {pipe} {base} {unit} file={own?.name} wrap={own?.info.wrapped} opening={opening !== undefined || busy > 0 || !renderer} bind:model bind:open={selected} {remember} onopen={openFile} onclose={closeFile} />
      </div>
    </section>
  </main>
</div>

<style>
  .shell { position: relative; display: grid; grid-template-rows: auto minmax(0, 1fr); height: 100dvh; overflow: clip; }
  header { display: flex; align-items: center; gap: var(--space-md); padding: var(--space-xs) var(--space-md); border-bottom: 1px solid var(--color-rule); background: var(--color-paper-2); }
  h1 { font-size: var(--text-lg); margin-right: var(--space-md); white-space: nowrap; }
  .back { display: flex; gap: var(--space-xs); }
  .back .btn { width: 36px; padding: 0; }
  @media (pointer: coarse) { .back .btn { width: 44px; } }
  .export { display: flex; align-items: center; gap: var(--space-md); margin-left: auto; }
  main { position: relative; display: grid; grid-template-columns: minmax(0, 1fr) var(--panel); min-height: 0; }
  .stage { position: relative; min-width: 0; min-height: 0; overflow: clip; }
  .state { position: absolute; inset: 0; display: grid; place-content: center; padding: var(--space-xl); color: var(--color-muted); text-align: center; overflow-wrap: anywhere; pointer-events: none; }
  .note { position: absolute; left: var(--space-md); right: var(--space-md); top: var(--space-md); display: grid; justify-items: start; gap: var(--space-xs); font-size: var(--text-sm); font-weight: 400; font-variant-numeric: tabular-nums; color: var(--color-accent); pointer-events: none; }
  .note .btn { pointer-events: auto; }
  /* One row; without room for both, the handles go above the slice. */
  .tools { position: absolute; left: var(--space-md); right: var(--space-md); bottom: var(--space-md); display: flex; flex-wrap: wrap-reverse; align-items: center; gap: var(--space-sm); pointer-events: none; }
  .tools > * { pointer-events: auto; }
  .mode { display: flex; font-size: var(--text-sm); }
  .mode button { display: inline-flex; align-items: center; gap: var(--space-xs); min-height: 44px; padding: 0 var(--space-md); border: 1px solid var(--color-muted); background: var(--color-paper); color: var(--color-ink-2); font: inherit; cursor: pointer; }
  .mode button:first-child { border-radius: var(--radius-card) 0 0 var(--radius-card); }
  .mode button:last-child { margin-left: -1px; border-radius: 0 var(--radius-card) var(--radius-card) 0; }
  .mode button:hover { background: var(--color-paper-3); }
  .mode button[aria-pressed="true"] { background: var(--color-ink-2); color: var(--color-paper); }
  .slice.ticks { position: relative; display: grid; grid-template-columns: auto; align-items: center; gap: var(--space-sm); max-width: 100%; padding: var(--space-2xs) var(--space-md); background: var(--color-paper); font-size: var(--text-sm); }
  .slice.on { grid-template-columns: auto auto minmax(0, 1fr) 4.8rem; width: 34rem; }
  .slice input[type='range'] { width: 100%; }
  output { font-weight: 400; font-variant-numeric: tabular-nums; color: var(--color-ink-2); text-align: right; white-space: nowrap; }
  .toggle { display: inline-flex; align-items: center; gap: var(--space-xs); min-height: 40px; cursor: pointer; }
  .toggle input { width: 18px; height: 18px; }
  .panel { display: grid; grid-template-rows: auto minmax(0, 1fr); min-height: 0; border-left: 1px solid var(--color-rule); background: var(--color-paper-2); color: var(--color-ink); }
  /* Wider than the line it sits on, so it is easy to grab. */
  .divider { position: absolute; top: 0; bottom: 0; right: calc(var(--panel) - 6px); z-index: var(--z-base); width: 12px; cursor: col-resize; touch-action: none; }
  .divider::before { content: ""; position: absolute; inset: 0 5px; }
  .divider::after { content: ""; position: absolute; top: 50%; left: 4px; width: 4px; height: 40px; margin-top: -20px; border-radius: var(--radius-pill); background: var(--color-muted); }
  .divider:hover::before, .divider.held::before { background: var(--color-muted); }
  .divider:hover::after, .divider.held::after { background: var(--color-ink); }
  .divider:focus-visible { outline-offset: -2px; }
  @media (pointer: coarse) { .divider { right: calc(var(--panel) - 12px); width: 24px; } .divider::before { inset: 0 11px; } .divider::after { left: 10px; } }
  .head { display: flex; align-items: center; justify-content: space-between; padding: var(--space-xs) var(--space-md); border-bottom: 1px solid var(--color-rule); }
  .scroll { overflow-y: auto; overscroll-behavior: contain; scrollbar-gutter: stable; }
  .choices { display: flex; flex-wrap: wrap; gap: var(--space-xs) var(--space-lg); padding: var(--space-sm) var(--space-md) 0; }

  .phone header { position: absolute; inset: 0 0 auto; z-index: var(--z-raised); border: 0; background: none; pointer-events: none; }
  .phone header .btn { pointer-events: auto; }
  .phone header .btn:not(.btn--primary) { background: var(--color-paper-2); }
  .phone h1 { margin: 0 auto 0 0; }
  .phone .export { margin: 0; }
  .phone main { position: absolute; inset: 0; display: block; }
  .phone .stage { height: var(--tall); }
  .phone .state { bottom: var(--head); }
  .phone .note { top: calc(var(--space-3xl) - var(--space-lg)); }
  /* Stops rising where the boat does, so the sheet slides over it instead of pushing it into the header. */
  .phone .tools { bottom: calc(var(--covered) + var(--space-sm)); }
  .phone .panel { position: absolute; inset: auto 0 0; z-index: var(--z-raised); height: var(--full); border: 0; border-top: 1px solid var(--color-rule-2); transform: translateY(calc(var(--full) - var(--shown))); }
  .phone .head { gap: var(--space-md); height: var(--head); padding-block: 0; }
  .phone h2 { flex: 1; max-width: none; height: 100%; }
  .phone .scroll { padding-bottom: calc(var(--full) - var(--shown)); scrollbar-gutter: auto; }
  /* Room for the last field to move to the top, see focused(). */
  .phone .scroll:has(:global(input[type='number']:focus)) { padding-bottom: var(--full); }
  .grip { position: relative; width: 100%; height: 100%; padding: var(--space-sm) 0 0; border: 0; background: none; color: inherit; font: inherit; letter-spacing: inherit; text-align: left; touch-action: none; cursor: grab; }
  .grip:focus-visible { outline-offset: -2px; }
  /* The bar that says "pull me", centred on the sheet rather than on the button. */
  .grip::before { content: ""; position: fixed; top: var(--space-xs); left: 50%; width: 40px; height: 4px; margin-left: -20px; border-radius: var(--radius-pill); background: var(--color-muted); }
</style>
