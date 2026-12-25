<script lang="ts">
  import { onMount } from 'svelte';
  import Divider from './components/Divider.svelte';
  import ExportButton from './components/ExportButton.svelte';
  import FileName from './components/FileName.svelte';
  import Icon from './components/Icon.svelte';
  import Keys from './components/Keys.svelte';
  import Program from './components/Program.svelte';
  import Select from './components/Select.svelte';
  import Tools from './components/Tools.svelte';
  import Viewport from './components/Viewport.svelte';
  import { type FieldData, load } from './lib/data';
  import { meshed, summary } from './lib/export';
  import { opened, places } from './lib/handles';
  import { History } from './lib/history.svelte';
  import { open, type Opened } from './lib/open';
  import { type Box, MAX_OPS, MODEL, type Model, type Op, type Pipe, python, resize, type Source, stem } from './lib/ops';
  import { check } from './lib/own';
  import { Renderer, type Slice } from './lib/renderer';
  import { save } from './lib/save';
  import { isSlicer, KEEP_MINUTES, LASTING, link, MAX_BYTES, NOTICE, SLICERS, type Target, targets, upload, uploads } from './lib/slicers';
  import { decode, encode, EXAMPLES, type Shape } from './lib/share';
  import { HEAD, Sheet } from './lib/sheet.svelte';
  import { qty, together } from './lib/text';

  let canvas = $state<HTMLCanvasElement>();
  let renderer = $state.raw<Renderer>();
  let boat = $state.raw<FieldData>();
  // The person's own model, while one is open. It is not part of the URL, and leaves the device only as the mesh that
  // Open in a slicer uploads.
  let own = $state.raw<Opened>();
  /** A name typed for the saved file, or empty for the default. */
  let named = $state('');
  const unit = $derived(own?.data.unit ?? 1);
  const linked = decode(location.hash);
  let model = $state<Model>(linked.model);
  let pipe = $state<Pipe>({ source: linked.source, ops: linked.ops });
  const name = $derived(named || stem(pipe.source, own?.name));
  const base = $derived<Box>((own ? own.data.variants.original : boat?.variants[model])?.bounds ?? { lo: [-29.18, -15.5, 0], hi: [30.83, 15.5, 48] });
  // The line of code that is open for editing, which is also what has arms in the preview.
  let selected = $state<Op | Source>();
  let turn = $state(false);
  const placeable = $derived.by(() => { const all = places(base, pipe), i = opened(all, selected); return i >= 0 && all[i].placed; });
  let slice = $state<Slice>({ on: false, axis: 1, at: 0 });
  let failed = $state('');
  let busy = $state(0);
  let note = $state('');
  let copied = $state('');
  // What the export button makes, remembered between visits. Slicers need an upload, which only the site can take.
  const canUpload = uploads(location);
  const choices = targets(canUpload);
  let kept: string | null = null;
  try { kept = localStorage.getItem('benchysdf.target'); } catch { /* storage blocked: start with the 3MF */ }
  let target = $state<Target>(choices.find((c) => c.value === kept)?.value ?? '3mf');
  // The last file sent to a slicer: the note links to it, and offers it as a download if the slicer did not open.
  let sent = $state.raw<{ href: string; file: Blob; name: string; slicer: string }>();
  let uploading = $state(false);
  // Stops the export that is running.
  let stop: AbortController | undefined;
  function aim(t: Target) {
    target = t; sent = undefined;
    try { localStorage.setItem('benchysdf.target', t); } catch { /* not remembered */ }
    note = '';
  }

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
      if (import.meta.env.DEV) window.benchy = { renderer };
    } catch (e) { fail(e); }
  }
  onMount(() => {
    void begin();
    const lost = (e: Event) => { e.preventDefault(); fail('the browser took the GPU away'); renderer = undefined; };
    canvas!.addEventListener('webglcontextlost', lost);
    canvas!.addEventListener('webglcontextrestored', () => void begin());
  });

  // On an upright screen the boat fills it and the operations sit in a sheet that pulls up from the bottom.
  let width = $state(innerWidth), height = $state(innerHeight);
  const phone = $derived(width <= 960 && height > width);
  // Finer detail takes longer and more memory: phones start one step coarser.
  let picked = $state<number>();
  const detail = $derived(picked ?? (phone ? 0.2 : 0.1));
  const sheet = new Sheet(() => height);
  const covered = $derived(phone ? Math.min(sheet.shown.current, sheet.stops[1]) : 0);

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

  // The URL always describes the shape on screen.
  $effect(() => {
    if (own) return;
    const hash = encode({ model, ...pipe });
    if (hash !== location.hash) window.history.replaceState(null, '', hash || location.pathname + location.search);
  });

  function show({ model: m, ...rest }: Shape) { model = m; pipe = rest; }
  const bare = (): Pipe => ({ source: MODEL, ops: [] });
  const items = (p: Pipe): (Op | Source)[] => [p.source, ...p.ops.flatMap((op) => [op, ...(op.other ? items(op.other) : [])])];
  function restore(hash: string) {
    const open = items(pipe).findIndex((x) => x === selected), many = items(pipe).length;
    show(decode(hash, unit));
    // Keep the same line open if there still is one.
    const now = items(pipe);
    selected = open < 0 ? undefined : now.length === many ? now[open] : now[Math.min(open, now.length - 1)];
  }
  const history = new History(() => encode({ model, ...pipe }), restore);
  const remember = () => history.remember();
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
      if (!own) parked = { model, ...($state.snapshot(pipe)) };
      renderer.load(got.data);
      own = got; pipe = bare(); history.clear(); slice = { ...slice, at: 0 };
      const { info, seconds } = got, size = together(info.hi.map((x, i) => Number((x - info.lo[i]).toPrecision(3))), ' × ');
      const fixed = info.wrapped ? `closed with a ${qty(info.wrapped, 'mm')} skin` : [info.holes && `${qty(info.holes, info.holes > 1 ? 'holes' : 'hole')} closed`, info.flipped && 'flipped triangles turned'].filter(Boolean).join(', ');
      note = `${qty(size, 'mm')}, ${qty(info.triangles.toLocaleString('en'), 'triangles')}${fixed && `, ${fixed}`}, read in ${qty(seconds.toFixed(1), 's')}`;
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
    own = undefined; note = ''; history.clear(); slice = { ...slice, at: 0 };
    show(parked ?? { model: 'original', ...bare() });
  }
  const mac = /Mac|iPhone|iPad/.test(navigator.userAgent);
  function keys(e: KeyboardEvent) {
    if (!(e.metaKey || e.ctrlKey) || (e.target as HTMLElement).matches('input[type=number]')) return;
    const key = e.key.toLowerCase(), back = key === 'z' && !e.shiftKey, forth = (key === 'z' && e.shiftKey) || (key === 'y' && !e.shiftKey);
    if (!back && !forth) return;
    e.preventDefault();
    if (back) history.undo();
    else history.redo();
  }
  async function copy() {
    try { await navigator.clipboard.writeText(python(base, pipe, model, own?.name, own?.info.wrapped, name)); copied = 'Copied'; }
    catch { copied = 'The browser blocked copying'; }
    setTimeout(() => (copied = ''), 2000);
  }

  async function send() {
    if (!renderer || busy) return;
    busy = 0.01; note = ''; sent = undefined;
    const abort = (stop = new AbortController()), { signal } = abort;
    const to = target, format = to === 'stl' ? 'stl' : '3mf', as = name;
    // The user's own file goes up as "model", so its name stays on their device, and so does a name typed for the file.
    // Decided now: the file can be closed while it meshes (a share link opened in the same tab), and its name must not go
    // up then either.
    const sentAs = own ? 'model' : stem(pipe.source);
    try {
      const { file, stats } = await meshed(renderer, model, $state.snapshot(pipe), detail * unit, format, (t) => (busy = Math.max(0.01, t)), signal);
      if (!stats.triangles) throw new Error('nothing is left of the shape');
      const blob = new Blob([file], { type: `model/${format}` });
      if (isSlicer(to)) {
        // A link the person follows, not a jump made for them: meshing can outlast the click that allows a page to open
        // an app, and a browser without the slicer would leave the page for an error. Whatever stops the upload, the
        // 3MF is made already, so it is offered as a download instead of meshing again.
        const slicer = SLICERS[to].name, done = { href: '', file: blob, name: `${as}.3mf`, slicer };
        const why = blob.size > MAX_BYTES ? `Over ${qty(MAX_BYTES / 1024 ** 2, 'MB')}, too large to upload` : await (async () => {
          uploading = true;
          try { done.href = link(to, await upload(blob, sentAs, signal)); return ''; }
          catch (e) { if (signal.aborted) throw e; return `Upload failed (${e instanceof Error ? e.message : String(e)})`; }
        })();
        sent = done;
        if (why) note = `${summary(stats)}. ${why}: download it instead.`;
        else {
          note = `${summary(stats)}. Uploaded; the link works for ${LASTING}.`;
          // The link stops working on the site, so it goes from the page too; the download stays.
          setTimeout(() => { if (sent === done) { sent = { ...done, href: '' }; note = `${summary(stats)}. The link expired: press Open in ${done.slicer} again.`; } }, KEEP_MINUTES * 60_000);
        }
      } else {
        await save(`${as}.${format}`, blob);
        note = summary(stats);
      }
    } catch (e) { note = signal.aborted ? 'Export cancelled.' : `Export failed: ${e instanceof Error ? e.message : String(e)}`; }
    busy = 0; uploading = false;
    if (stop === abort) stop = undefined;
  }
</script>

<svelte:window onkeydown={keys} onhashchange={() => { closeFile(); show(decode(location.hash)); }} ondragover={(e) => e.preventDefault()} ondrop={(e) => { e.preventDefault(); const f = e.dataTransfer?.files[0]; if (f) void openFile(f); }} onresize={sized} />

{#snippet examples()}
  <Select label="Example" value={loaded} shown="Custom" options={[{ value: '', label: 'None' }, ...Object.keys(EXAMPLES).map((name) => ({ value: name, label: name }))]} onchange={example} />
{/snippet}
{#snippet saveAs()}
  <FileName {name} fallback={stem(pipe.source, own?.name)} ext={target === 'stl' ? 'stl' : '3mf'} onname={(v) => (named = v)} />
{/snippet}
{#snippet details()}
  <Select label="Detail" value={detail} options={[0.3, 0.2, 0.1].map((mm) => ({ value: mm, label: qty(Number((mm * unit).toPrecision(3)), 'mm') }))} onchange={(mm) => (picked = mm)} />
{/snippet}

<div class="shell" class:phone style:--tall="{height}px" style:--shown="min({sheet.shown.current}px, 100dvh)" style:--full="{sheet.stops[2]}px" style:--head="{HEAD}px" style:--covered="{covered}px" style:--panel="{panel}px">
  <header>
    <h1>Benchy SDF</h1>
    {#if !phone}{@render examples()}{/if}
    <div class="back">
      <button type="button" class="btn" aria-label="Undo" aria-keyshortcuts="Control+Z Meta+Z" title="Undo ({mac ? '⌘Z' : 'Ctrl+Z'})" disabled={!history.past.length} onclick={() => history.undo()}><Icon name="undo" /></button>
      <button type="button" class="btn" aria-label="Redo" aria-keyshortcuts="Control+Shift+Z Meta+Shift+Z Control+Y" title="Redo ({mac ? '⇧⌘Z' : 'Ctrl+Shift+Z'})" disabled={!history.ahead.length} onclick={() => history.redo()}><Icon name="redo" /></button>
    </div>
    <div class="export">
      {#if !phone}{@render details()}{@render saveAs()}{/if}
      <ExportButton {target} options={choices} {busy} {uploading} disabled={!renderer} short={phone} onchoose={aim} onsend={() => void send()} oncancel={() => stop?.abort()} />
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
        <!-- Its own line, so no other note covers it: pressing the button uploads while a slicer is the target. -->
        {#if isSlicer(target)}<p class="notice">{NOTICE}</p>{/if}
        <p role="status">{opening === undefined ? note : opening ? `Measuring the distance field, ${Math.round(opening * 100)}%` : wrapping ? 'Closing it with a skin, which takes a few seconds' : 'Reading the file'}</p>
        {#if sent && opening === undefined && !busy}
          <div class="sent">
            {#if sent.href}<a class="btn btn--primary" href={sent.href}><Icon name="external" />Open in {sent.slicer}</a>{/if}
            <button type="button" class="btn" onclick={() => sent && void save(sent.name, sent.file)}><Icon name="download" />Download 3MF instead</button>
          </div>
        {/if}
        {#if unclosed && opening === undefined}
          <!-- Walls get thicker, so it is offered, never done unasked. -->
          <button type="button" class="btn" onclick={() => unclosed && void openFile(unclosed, true)}>Close it with a thin skin</button>
        {/if}
      </div>
      <Tools bind:slice bind:turn {placeable} {unit} hidden={phone && sheet.stop === 2} keys={!phone} />
    </section>

    {#if !phone}<Divider {panel} least={LEAST} {most} reset={PANEL} onwiden={widen} />{/if}

    <section class="panel" aria-label="Operations">
      <div class="head">
        {#if phone}
          <h2><button type="button" class="grip" aria-expanded={sheet.stop > 0} onpointerdown={(e) => sheet.grab(e)} onpointermove={(e) => sheet.drag(e)} onpointerup={() => sheet.drop()} onpointercancel={() => sheet.drop()} aria-keyshortcuts="ArrowUp ArrowDown Home End" title="Drag, or use the arrow keys, to raise or lower the list" onkeydown={(e) => { if (!e.metaKey && !e.ctrlKey && !e.altKey && sheet.key(e.key)) e.preventDefault(); }}>Operations</button></h2>
        {:else}
          <h2>Python</h2>
        {/if}
        <button type="button" class="btn" onclick={() => void copy()}><Icon name={copied === 'Copied' ? 'check' : 'copy'} />{copied || 'Copy Python'}</button>
      </div>
      <div class="scroll" inert={phone && sheet.stop === 0} onfocusin={focused}>
        {#if phone}<div class="choices">{@render examples()}{@render details()}{@render saveAs()}<Keys /></div>{/if}
        <Program {pipe} {base} {unit} {name} file={own?.name} wrap={own?.info.wrapped} opening={opening !== undefined || busy > 0 || !renderer} bind:model bind:open={selected} {remember} onopen={openFile} onclose={closeFile} check={renderer && ((source: Source, text: string) => check(renderer!, source, text))} />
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
  .notice { color: var(--color-muted); }
  .sent { display: flex; flex-wrap: wrap; gap: var(--space-xs); }
  .sent a { text-decoration: none; }
  .panel { display: grid; grid-template-rows: auto minmax(0, 1fr); min-height: 0; border-left: 1px solid var(--color-rule); background: var(--color-paper-2); color: var(--color-ink); }
  .head { display: flex; align-items: center; justify-content: space-between; padding: var(--space-xs) var(--space-md); border-bottom: 1px solid var(--color-rule); }
  .scroll { overflow-y: auto; overscroll-behavior: contain; scrollbar-gutter: stable; }
  .choices { display: flex; flex-wrap: wrap; gap: var(--space-xs) var(--space-lg); padding: var(--space-sm) var(--space-md) 0; }

  .phone header { position: absolute; inset: 0 0 auto; z-index: var(--z-raised); border: 0; background: none; pointer-events: none; }
  /* Global: the export button, its arrow and its list are drawn by ExportButton and Select. The list is a popover,
     above everything, but would still inherit `none` from the header. */
  .phone header :global(.btn), .phone header :global(.select), .phone header :global([popover]) { pointer-events: auto; }
  .phone header .btn:not(.btn--primary) { background: var(--color-paper-2); }
  .phone h1 { min-width: 0; margin: 0 auto 0 0; overflow: hidden; text-overflow: ellipsis; }
  .phone .export { margin: 0; }
  .phone main { position: absolute; inset: 0; display: block; }
  .phone .stage { height: var(--tall); }
  .phone .state { bottom: var(--head); }
  .phone .note { top: calc(var(--space-3xl) - var(--space-lg)); }
  /* Stops rising where the boat does, so the sheet slides over it instead of pushing it into the header. */
  .phone .stage { --tools-bottom: calc(var(--covered) + var(--space-sm)); }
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
