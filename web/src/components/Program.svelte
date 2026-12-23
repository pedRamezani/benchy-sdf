<script lang="ts">
  import { type Box, definitions, imports, type Model, type Pipe, plan, stem } from '../lib/ops';
  import Code from './Code.svelte';
  import Steps, { type Desk } from './Steps.svelte';

  let { pipe, base, unit, file, wrap = 0, opening, model = $bindable(), open = $bindable(), remember, onopen, onclose, check }: { pipe: Pipe; base: Box; unit: number; /** Name of the person's own model, if one is open. */ file?: string; /** The skin it was closed with, if any. */ wrap?: number; opening: boolean; model: Model; open?: Desk['open']; remember: () => void; onopen: (f: File) => void; onclose: () => void; check?: Desk['check'] } = $props();

  const whole = $derived(plan(base, pipe)), defs = $derived(definitions(whole));
  // What every level of nesting shares: at most one thing is open for editing.
  let adding = $state<Pipe>();
  const desk: Desk = {
    get open() { return open; }, set open(v) { open = v; },
    get adding() { return adding; }, set adding(v) { adding = v; },
    get model() { return model; }, set model(v) { model = v; },
    get unit() { return unit; }, get file() { return file; }, get wrap() { return wrap; }, get opening() { return opening; }, get whole() { return pipe; }, get names() { return defs.names; },
    get check() { return check; },
    remember: () => remember(), onopen: (f) => onopen(f), onclose: () => onclose()
  };
</script>

<div class="program">
  <div class="line"><Code text={imports(pipe, file)} /></div>
  {#each defs.lines as line (line)}<div class="line def"><Code text={line} /></div>{/each}
  <div class="line"><Code text="shape = (" /></div>
  <Steps {pipe} plan={whole} {desk} />
  <div class="line"><Code text=")" /></div>
  <div class="line"><Code text="shape.save({JSON.stringify(stem(pipe.source, file) + '.3mf')})" /></div>
</div>

<style>
  .program { display: grid; grid-template-columns: minmax(0, 1fr); align-content: start; padding-block: var(--space-xs) var(--space-lg); }
  /* The frame around the steps cannot be edited, so it stays in the background. */
  .line { padding: var(--space-2xs) var(--space-md); color: var(--color-muted); overflow-wrap: anywhere; --code-value: currentColor; }
  /* A definition can hold code over several lines, such as a shape of your own in GLSL. */
  .def { white-space: pre-wrap; }
</style>
