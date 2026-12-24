<script lang="ts">
  import { type Box, definitions, fileName, imports, type Model, type Pipe, plan, SHAPES, type Source, stem } from '../lib/ops';
  import Code from './Code.svelte';
  import CodeEditor from './CodeEditor.svelte';
  import type { Checked } from '../lib/own';
  import Steps, { type Desk } from './Steps.svelte';

  let { pipe, base, unit, name, onname, file, wrap = 0, opening, model = $bindable(), open = $bindable(), remember, onopen, onclose, check }: { pipe: Pipe; base: Box; unit: number; /** What the result is saved as, without its extension. */ name: string; /** A new name typed, or empty for the default. */ onname: (v: string) => void; /** Name of the person's own model, if one is open. */ file?: string; /** The skin it was closed with, if any. */ wrap?: number; opening: boolean; model: Model; open?: Desk['open']; remember: () => void; onopen: (f: File) => void; onclose: () => void; check?: (source: Source, text: string) => Checked } = $props();

  const whole = $derived(plan(base, pipe)), defs = $derived(definitions(whole));
  // What every level of nesting shares: at most one thing is open for editing.
  let adding = $state<Pipe>();
  const desk: Desk = {
    get open() { return open; }, set open(v) { open = v; },
    get adding() { return adding; }, set adding(v) { adding = v; },
    get model() { return model; }, set model(v) { model = v; },
    get unit() { return unit; }, get file() { return file; }, get wrap() { return wrap; }, get opening() { return opening; }, get whole() { return pipe; }, get names() { return defs.names; },
    remember: () => remember(), onopen: (f) => onopen(f), onclose: () => onclose()
  };
</script>

<div class="program">
  <div class="line"><Code text={imports(pipe, file)} /></div>
  {#each defs.defs as def (def.name)}
    <!-- Text of a shape's own, such as its GLSL, is edited where it is printed. -->
    {#if SHAPES[def.sources[0].id].edit}<CodeEditor {def} {check} remember={() => remember()} />
    {:else}<div class="line"><Code text={def.line} /></div>{/if}
  {/each}
  <div class="line"><Code text="shape = (" /></div>
  <Steps {pipe} plan={whole} {desk} />
  <div class="line"><Code text=")" /></div>
  <!-- The name in quotes is the name of the downloaded file too. -->
  <div class="line save"><Code text='shape.save("' /><input class="name" type="text" name="file-name" aria-label="File name, for Python and the download" value={name} placeholder={stem(pipe.source, file)} spellcheck="false" autocomplete="off" style:width="calc({Math.max(4, name.length)}ch + 6px)"
    onchange={(e) => { const v = fileName(e.currentTarget.value); onname(v === stem(pipe.source, file) ? '' : v); e.currentTarget.value = name; }}
    onkeydown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} /><Code text='.3mf")' /></div>
</div>

<style>
  .program { display: grid; grid-template-columns: minmax(0, 1fr); align-content: start; padding-block: var(--space-xs) var(--space-lg); }
  /* The frame around the steps cannot be edited, so it stays in the background. */
  .save { display: flex; flex-wrap: wrap; align-items: center; }
  /* Reads as the string it is until it is edited; the line under it says it can be. */
  .name { box-sizing: border-box; max-width: 100%; margin: 0 1px; padding: 0 2px; border: 0; border-bottom: 1px dashed var(--color-muted); border-radius: 0; background: none; color: var(--color-code-value); font: var(--text-sm)/1.4 var(--font-code); }
  .name { min-height: 32px; }
  @media (pointer: coarse) { .name { min-height: 44px; } }
  .name:hover { border-bottom-color: var(--color-ink); }
  .name:focus { border-bottom-style: solid; background: var(--color-paper); color: var(--color-ink); }
  .line { padding: var(--space-2xs) var(--space-md); color: var(--color-muted); overflow-wrap: anywhere; --code-value: currentColor; }
</style>
