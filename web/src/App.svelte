<script lang="ts">
  import { onMount } from 'svelte';
  import Program from './components/Program.svelte';
  import Viewport from './components/Viewport.svelte';
  import { type FieldData, load } from './lib/data';
  import type { Stats } from './lib/mesher';
  import MeshWorker from './lib/mesher.worker?worker&inline';
  import { AXES, type Box, type Model, MODELS, type Op, python } from './lib/ops';
  import { Renderer, type Slice } from './lib/renderer';
  import { decode, encode, EXAMPLES, type Shape } from './lib/share';

  let canvas = $state<HTMLCanvasElement>();
  let renderer = $state.raw<Renderer>();
  let data = $state.raw<FieldData>();
  const linked = decode(location.hash);
  let model = $state<Model>(linked.model);
  let ops = $state<Op[]>(linked.ops);
  const base = $derived<Box>(data?.variants[model].bounds ?? { lo: [-29.18, -15.5, 0], hi: [30.83, 15.5, 48] });
  let slice = $state<Slice>({ on: false, axis: 1, at: 0 });
  let failed = $state('');
  let history = $state.raw<string[]>([]);
  let detail = $state(0.3);
  let busy = $state(0);
  let note = $state('');
  let copied = $state('');

  onMount(async () => {
    try {
      data = await load();
      renderer = new Renderer(canvas!, data);
      if (import.meta.env.DEV) (window as any).benchy = { renderer };
    } catch (e) { failed = e instanceof Error ? e.message : String(e); }
  });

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
      const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([file], { type: 'model/stl' })), download: 'benchy.stl' });
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
      note = `${stats.size.map((x) => x.toFixed(1)).join(' × ')} mm, ${(stats.volume / 1000).toFixed(2)} cm³, ${stats.triangles.toLocaleString('en')} triangles`;
    } catch (e) { note = `Export failed: ${e instanceof Error ? e.message : e}`; }
    busy = 0;
  }
</script>

<svelte:window onkeydown={keys} onhashchange={() => show(decode(location.hash))} />

<div class="shell">
  <header>
    <h1>Benchy SDF</h1>
    <label class="field"><span>Model</span>
      <select name="model" value={model} onchange={(e) => { remember(); model = e.currentTarget.value as Model; }}>
        {#each Object.entries(MODELS) as [id, label] (id)}<option value={id}>{label}</option>{/each}
      </select>
    </label>
    <label class="field"><span>Example</span>
      <select name="example" onchange={(e) => { example(e.currentTarget.value); e.currentTarget.value = ''; }}>
        <option value="" selected disabled>Examples</option>
        {#each Object.keys(EXAMPLES) as name (name)}<option>{name}</option>{/each}
        <option value="plain">No operations</option>
      </select>
    </label>
    <button type="button" class="btn" disabled={!history.length} onclick={undo}>Undo</button>
    <div class="export">
      <label class="field"><span>Detail</span>
        <select name="detail" bind:value={detail}>
          <option value={0.5}>0.5 mm</option><option value={0.3}>0.3 mm</option><option value={0.2}>0.2 mm</option>
        </select>
      </label>
      <button type="button" class="btn btn--primary" aria-busy={busy > 0} disabled={!renderer} onclick={download}>
        {busy ? `Meshing ${Math.round(busy * 100)}%` : 'Download STL'}
      </button>
    </div>
  </header>

  <main>
    <section class="stage" aria-label="Preview">
      <Viewport {renderer} {model} {ops} {slice} bind:canvas />
      {#if failed}
        <p class="state" role="alert">The preview could not start: {failed}. The Python on this page still works.</p>
      {:else if !renderer}
        <p class="state" role="status">Unpacking the distance field</p>
      {/if}
      <p class="note" role="status">{note}</p>
      <div class="slice ticks">
        <label class="toggle"><input type="checkbox" name="slice" bind:checked={slice.on} />Slice</label>
        <label class="field"><span>Across</span>
          <select name="slice-axis" bind:value={slice.axis} disabled={!slice.on}>
            {#each AXES as axis, i (axis)}<option value={i}>{axis}</option>{/each}
          </select>
        </label>
        <input type="range" name="slice-at" aria-label="Slice position in mm" min="-60" max="90" step="0.1" bind:value={slice.at} disabled={!slice.on} />
        <output>{slice.at.toFixed(1)} mm</output>
      </div>
    </section>

    <section class="panel" aria-label="Operations">
      <div class="head">
        <h2>Python</h2>
        <button type="button" class="btn" onclick={copy}>{copied || 'Copy Python'}</button>
      </div>
      <div class="scroll"><Program {ops} {base} {model} {remember} /></div>
    </section>
  </main>
</div>

<style>
  .shell { display: grid; grid-template-rows: auto minmax(0, 1fr); height: 100dvh; }
  header { display: flex; align-items: center; gap: var(--space-md); padding: var(--space-xs) var(--space-md); border-bottom: 1px solid var(--color-rule); background: var(--color-paper-2); }
  h1 { font-size: var(--text-lg); margin-right: var(--space-md); }
  .export { display: flex; align-items: center; gap: var(--space-md); margin-left: auto; }
  main { display: grid; grid-template-columns: minmax(0, 1fr) 27rem; min-height: 0; }
  .stage { position: relative; min-width: 0; min-height: 0; overflow: hidden; }
  .state { position: absolute; inset: 0; display: grid; place-content: center; padding: var(--space-xl); color: var(--color-muted); text-align: center; pointer-events: none; }
  .note { position: absolute; left: var(--space-md); top: var(--space-md); font-size: var(--text-sm); font-weight: 400; font-variant-numeric: tabular-nums; color: var(--color-accent); pointer-events: none; }
  .slice.ticks { position: absolute; left: var(--space-md); right: var(--space-md); bottom: var(--space-md); display: grid; grid-template-columns: auto auto minmax(0, 1fr) 5.5rem; align-items: center; gap: var(--space-md); max-width: 36rem; padding: var(--space-2xs) var(--space-md); background: var(--color-paper); font-size: var(--text-sm); }
  .slice input[type='range'] { width: 100%; }
  .slice input:disabled { opacity: 0.55; cursor: not-allowed; }
  output { font-weight: 400; font-variant-numeric: tabular-nums; color: var(--color-ink-2); text-align: right; white-space: nowrap; }
  .toggle { display: inline-flex; align-items: center; gap: var(--space-xs); min-height: 40px; cursor: pointer; }
  .toggle input { width: 18px; height: 18px; }
  .panel { display: grid; grid-template-rows: auto minmax(0, 1fr); min-height: 0; border-left: 1px solid var(--color-rule); background: var(--color-paper-2); color: var(--color-ink); }
  .head { display: flex; align-items: center; justify-content: space-between; padding: var(--space-xs) var(--space-md); border-bottom: 1px solid var(--color-rule); }
  .scroll { overflow-y: auto; scrollbar-gutter: stable; }
  @media (max-width: 60rem) {
    .shell { height: auto; min-height: 100dvh; }
    header { flex-wrap: wrap; gap: var(--space-xs) var(--space-md); }
    .export { display: contents; }
    h1 { flex: 1 1 8rem; margin: 0; }
    header > .btn { order: 1; }
    .export .btn { order: 2; }
    /* Second row: the three choices share the width, each still labelled for screen readers. */
    header .field { order: 3; flex: 1 1 5rem; min-width: 0; }
    header .field span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
    header .field:has([name="model"]) { flex-grow: 2.5; }
    header select { width: 100%; text-overflow: ellipsis; }
    main { grid-template-columns: minmax(0, 1fr); grid-template-rows: 46svh auto; }
    /* The boat stays in view while its operations are edited below it. */
    .stage { position: sticky; top: 0; z-index: var(--z-raised); background: var(--color-paper); border-bottom: 1px solid var(--color-rule); }
    .panel { border-left: 0; }
    .scroll { overflow: visible; }
    .slice.ticks { left: var(--space-xs); right: var(--space-xs); bottom: var(--space-xs); gap: var(--space-xs); padding-inline: var(--space-xs); grid-template-columns: auto auto minmax(0, 1fr) 4.8rem; }
  }
</style>
