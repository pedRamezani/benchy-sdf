<script lang="ts">
  import { type Box, imports, type Model, type Pipe, plan, stem } from '../lib/ops';
  import Steps, { type Desk } from './Steps.svelte';

  let { pipe, base, unit, file, opening, model = $bindable(), open = $bindable(), remember, onopen, onclose }: { pipe: Pipe; base: Box; unit: number; /** Name of the person's own model, if one is open. */ file?: string; opening: boolean; model: Model; open?: Desk['open']; remember: () => void; onopen: (f: File) => void; onclose: () => void } = $props();

  const whole = $derived(plan(base, pipe));
  // What every level of nesting shares: at most one thing is open for editing.
  let adding = $state<Pipe>();
  const desk: Desk = {
    get open() { return open; }, set open(v) { open = v; },
    get adding() { return adding; }, set adding(v) { adding = v; },
    get model() { return model; }, set model(v) { model = v; },
    get unit() { return unit; }, get file() { return file; }, get opening() { return opening; }, get whole() { return pipe; },
    remember: () => remember(), onopen: (f) => onopen(f), onclose: () => onclose()
  };
</script>

<div class="program">
  <code>{imports(pipe, file)}</code>
  <code>shape = (</code>
  <Steps {pipe} plan={whole} {desk} />
  <code>)</code>
  <code>shape.save({JSON.stringify(stem(pipe.source, file) + '.3mf')})</code>
</div>

<style>
  .program { display: grid; grid-template-columns: minmax(0, 1fr); align-content: start; padding-block: var(--space-xs) var(--space-lg); }
  code { display: block; padding: var(--space-2xs) var(--space-md); font-family: var(--font-code); font-size: var(--text-sm); color: var(--color-muted); overflow-wrap: anywhere; }
</style>
