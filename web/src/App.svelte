<script lang="ts">
  import { onMount } from 'svelte';
  import { cubicOut } from 'svelte/easing';
  import { Tween } from 'svelte/motion';
  import Program from './components/Program.svelte';
  import Viewport from './components/Viewport.svelte';
  import { load, type Variant } from './lib/data';
  import type { Stats } from './lib/mesher';
  import MeshWorker from './lib/mesher.worker?worker&inline';
  import { AXES, type Box, type Model, type Op, python } from './lib/ops';
  import { Renderer, type Slice } from './lib/renderer';
  import { save } from './lib/save';
  import { decode, encode, EXAMPLES, type Shape } from './lib/share';

  let canvas = $state<HTMLCanvasElement>();
  let renderer = $state.raw<Renderer>();
  let variants = $state.raw<Record<Model, Variant>>();
  const linked = decode(location.hash);
  let model = $state<Model>(linked.model);
  let ops = $state<Op[]>(linked.ops);
  const base = $derived<Box>(variants?.[model].bounds ?? { lo: [-29.18, -15.5, 0], hi: [30.83, 15.5, 48] });
  let slice = $state<Slice>({ on: false, axis: 1, at: 0 });
  let failed = $state('');
  let history = $state.raw<string[]>([]);
  let detail = $state(0.3);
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
      const data = await load();
      variants = data.variants;
      stage = 'sending it to the GPU';
      renderer = new Renderer(canvas!, data);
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

  // The URL always describes the shape on screen.
  $effect(() => {
    const hash = encode({ model, ops });
    if (hash !== location.hash) window.history.replaceState(null, '', hash || location.pathname + location.search);
  });

  function show(s: Shape) { model = s.model; ops = s.ops; }
  function remember() {
    const now = encode({ model, ops });
    if (history.at(-1) !== now) history = [...history.slice(-99), now];
  }
  function undo() {
    let last = history.at(-1);
    while (last !== undefined && last === encode({ model, ops })) { history = history.slice(0, -1); last = history.at(-1); }
    if (last === undefined) return;
    history = history.slice(0, -1);
    show(decode(last));
  }
  function example(name: string) { remember(); ops = structuredClone(EXAMPLES[name] ?? []); }
  function keys(e: KeyboardEvent) {
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key === 'z' && !(e.target as HTMLElement).matches('input[type=number]')) { e.preventDefault(); undo(); }
  }
  async function copy() {
    try { await navigator.clipboard.writeText(python(base, ops, model)); copied = 'Copied'; }
    catch { copied = 'The browser blocked copying'; }
    setTimeout(() => (copied = ''), 2000);
  }

  async function download() {
    if (!renderer || busy) return;
    busy = 0.01; note = '';
    try {
      const grid = (renderer.use(model), await renderer.grid($state.snapshot(ops) as Op[], detail, (t) => (busy = t * 0.6)));
      busy = 0.7;
      const { file, stats } = await new Promise<{ file: ArrayBuffer; stats: Stats }>((ok, no) => {
        const w = new MeshWorker();
        w.onmessage = (e) => { ok(e.data); w.terminate(); };
        w.onerror = (e) => { no(new Error(e.message)); w.terminate(); };
        w.postMessage(grid, [grid.values.buffer]);
      });
      if (!stats.triangles) throw new Error('nothing is left of the shape');
      await save('benchy.stl', new Blob([file], { type: 'model/stl' }));
      note = `${stats.size.map((x) => x.toFixed(1)).join(' × ')} mm, ${(stats.volume / 1000).toFixed(2)} cm³, ${stats.triangles.toLocaleString('en')} triangles`;
    } catch (e) { note = `Export failed: ${e instanceof Error ? e.message : e}`; }
    busy = 0;
  }
</script>

<svelte:window onkeydown={keys} onhashchange={() => show(decode(location.hash))} bind:innerWidth={width} bind:innerHeight={height} />

{#snippet examples()}
  <label class="field"><span>Example</span>
    <select name="example" onchange={(e) => { example(e.currentTarget.value); e.currentTarget.value = ''; }}>
      <option value="" selected disabled>Load one</option>
      {#each Object.keys(EXAMPLES) as name (name)}<option>{name}</option>{/each}
      <option value="plain">No operations</option>
    </select>
  </label>
{/snippet}
{#snippet details()}
  <label class="field"><span>Detail</span>
    <select name="detail" bind:value={detail}>
      <option value={0.5}>0.5 mm</option><option value={0.3}>0.3 mm</option><option value={0.2}>0.2 mm</option>
    </select>
  </label>
{/snippet}

<div class="shell" class:phone style:--shown="{shown.current}px" style:--full="{stops[2]}px" style:--head="{HEAD}px">
  <header>
    <h1>Benchy SDF</h1>
    {#if !phone}{@render examples()}{/if}
    <button type="button" class="btn" disabled={!history.length} onclick={undo}>Undo</button>
    <div class="export">
      {#if !phone}{@render details()}{/if}
      <button type="button" class="btn btn--primary" aria-busy={busy > 0} disabled={!renderer} onclick={download}>
        {busy ? `Meshing ${Math.round(busy * 100)}%` : 'Download STL'}
      </button>
    </div>
  </header>

  <main>
    <section class="stage" aria-label="Preview">
      <Viewport {renderer} {model} {ops} {slice} {covered} onfail={fail} bind:canvas />
      {#if failed}
        <p class="state" role="alert">The preview stopped while {failed}. The Python on this page still works.</p>
      {:else if !renderer}
        <p class="state" role="status">Unpacking the distance field</p>
      {/if}
      <p class="note" role="status">{note}</p>
      {#if !phone || stop < 2}
        <div class="slice ticks" class:on={slice.on}>
          <label class="toggle"><input type="checkbox" name="slice" bind:checked={slice.on} />Slice</label>
          {#if slice.on}
            <label class="field"><span class="visually-hidden">Across</span>
              <select name="slice-axis" bind:value={slice.axis}>
                {#each AXES as axis, i (axis)}<option value={i}>{axis}</option>{/each}
              </select>
            </label>
            <input type="range" name="slice-at" aria-label="Slice position in mm" min="-60" max="90" step="0.1" bind:value={slice.at} />
            <output>{slice.at.toFixed(1)} mm</output>
          {/if}
        </div>
      {/if}
    </section>

    <section class="panel" aria-label="Operations">
      <div class="head">
        {#if phone}
          <h2><button type="button" class="grip" aria-expanded={stop > 0} onpointerdown={grabbed} onpointermove={dragged} onpointerup={dropped} onpointercancel={dropped} onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); stop = stop ? 0 : 1; } }}>Operations</button></h2>
        {:else}
          <h2>Python</h2>
        {/if}
        <button type="button" class="btn" onclick={copy}>{copied || 'Copy Python'}</button>
      </div>
      <div class="scroll" inert={phone && stop === 0}>
        {#if phone}<div class="choices">{@render examples()}{@render details()}</div>{/if}
        <Program {ops} {base} bind:model {remember} />
      </div>
    </section>
  </main>
</div>

<style>
  .shell { position: relative; display: grid; grid-template-rows: auto minmax(0, 1fr); height: 100dvh; overflow: hidden; }
  header { display: flex; align-items: center; gap: var(--space-md); padding: var(--space-xs) var(--space-md); border-bottom: 1px solid var(--color-rule); background: var(--color-paper-2); }
  h1 { font-size: var(--text-lg); margin-right: var(--space-md); white-space: nowrap; }
  .export { display: flex; align-items: center; gap: var(--space-md); margin-left: auto; }
  main { display: grid; grid-template-columns: minmax(0, 1fr) min(27rem, 48vw); min-height: 0; }
  .stage { position: relative; min-width: 0; min-height: 0; overflow: hidden; }
  .state { position: absolute; inset: 0; display: grid; place-content: center; padding: var(--space-xl); color: var(--color-muted); text-align: center; overflow-wrap: anywhere; pointer-events: none; }
  .note { position: absolute; left: var(--space-md); right: var(--space-md); top: var(--space-md); font-size: var(--text-sm); font-weight: 400; font-variant-numeric: tabular-nums; color: var(--color-accent); pointer-events: none; }
  .slice.ticks { position: absolute; left: var(--space-md); bottom: var(--space-md); display: grid; grid-template-columns: auto; align-items: center; gap: var(--space-sm); max-width: calc(100% - 2 * var(--space-md)); padding: var(--space-2xs) var(--space-md); background: var(--color-paper); font-size: var(--text-sm); }
  .slice.on { grid-template-columns: auto auto minmax(0, 1fr) 4.8rem; width: 34rem; }
  .slice input[type='range'] { width: 100%; }
  output { font-weight: 400; font-variant-numeric: tabular-nums; color: var(--color-ink-2); text-align: right; white-space: nowrap; }
  .toggle { display: inline-flex; align-items: center; gap: var(--space-xs); min-height: 40px; cursor: pointer; }
  .toggle input { width: 18px; height: 18px; }
  .panel { display: grid; grid-template-rows: auto minmax(0, 1fr); min-height: 0; border-left: 1px solid var(--color-rule); background: var(--color-paper-2); color: var(--color-ink); }
  .head { display: flex; align-items: center; justify-content: space-between; padding: var(--space-xs) var(--space-md); border-bottom: 1px solid var(--color-rule); }
  .scroll { overflow-y: auto; overscroll-behavior: contain; scrollbar-gutter: stable; }
  .choices { display: flex; flex-wrap: wrap; gap: var(--space-xs) var(--space-lg); padding: var(--space-sm) var(--space-md) 0; }

  .phone header { position: absolute; inset: 0 0 auto; z-index: var(--z-raised); border: 0; background: none; pointer-events: none; }
  .phone header .btn { pointer-events: auto; }
  .phone header .btn:not(.btn--primary) { background: var(--color-paper-2); }
  .phone h1 { margin: 0 auto 0 0; }
  .phone .export { margin: 0; }
  .phone main { position: absolute; inset: 0; display: block; }
  .phone .stage { height: 100%; }
  .phone .state { bottom: var(--head); }
  .phone .note { top: calc(var(--space-3xl) - var(--space-lg)); }
  .phone .slice.ticks { bottom: calc(var(--shown) + var(--space-sm)); }
  .phone .panel { position: absolute; inset: auto 0 0; z-index: var(--z-raised); height: var(--full); border: 0; border-top: 1px solid var(--color-rule-2); transform: translateY(calc(var(--full) - var(--shown))); }
  .phone .head { gap: var(--space-md); height: var(--head); padding-block: 0; }
  .phone h2 { flex: 1; max-width: none; height: 100%; }
  .phone .scroll { padding-bottom: calc(var(--full) - var(--shown)); scrollbar-gutter: auto; }
  .grip { position: relative; width: 100%; height: 100%; padding: var(--space-sm) 0 0; border: 0; background: none; color: inherit; font: inherit; letter-spacing: inherit; text-align: left; touch-action: none; cursor: grab; }
  .grip:focus-visible { outline-offset: -2px; }
  /* The bar that says "pull me", centred on the sheet rather than on the button. */
  .grip::before { content: ""; position: fixed; top: var(--space-xs); left: 50%; width: 40px; height: 4px; margin-left: -20px; border-radius: var(--radius-pill); background: var(--color-muted); }
</style>
