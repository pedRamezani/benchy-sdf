<script lang="ts">
  import { AXES } from '../lib/ops';
  import type { Slice } from '../lib/renderer';
  import Icon from './Icon.svelte';
  import Keys from './Keys.svelte';
  import Select from './Select.svelte';

  /** Along the bottom of the preview: the slice through the shape, whether the open shape shows arms or rings, and the list of keys. */
  let { slice = $bindable(), turn = $bindable(), placeable, unit, hidden, keys }: { slice: Slice; turn: boolean; /** The open line places a shape, so it can be turned. */ placeable: boolean; unit: number; /** Covered by the sheet. */ hidden: boolean; /** Show the Keys button here; on a phone it is in the sheet. */ keys: boolean } = $props();
</script>

<div class="tools" inert={hidden}>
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
  {#if keys}<div class="keys"><Keys /></div>{/if}
</div>

<style>
  /* One row; without room for both, the handles go above the slice. */
  .tools { position: absolute; left: var(--space-md); right: var(--space-md); bottom: var(--tools-bottom, var(--space-md)); display: flex; flex-wrap: wrap-reverse; align-items: center; gap: var(--space-sm); pointer-events: none; }
  .tools > * { pointer-events: auto; }
  /* In the far corner, on the row of the other tools, away from the edits in the header. */
  .keys { margin-left: auto; }
  .keys :global(.btn) { background: var(--color-paper); }
  .keys :global(.btn:hover) { background: var(--color-paper-3); }
  .mode { display: flex; font-size: var(--text-sm); }
  .mode button { display: inline-flex; align-items: center; gap: var(--space-xs); min-height: 44px; padding: 0 var(--space-md); border: 1px solid var(--color-muted); background: var(--color-paper); color: var(--color-ink-2); font: inherit; cursor: pointer; }
  .mode button:first-child { border-radius: var(--radius-card) 0 0 var(--radius-card); }
  .mode button:last-child { margin-left: -1px; border-radius: 0 var(--radius-card) var(--radius-card) 0; }
  .mode button:hover { background: var(--color-paper-3); }
  .mode button[aria-pressed="true"] { background: var(--color-ink-2); color: var(--color-paper); }
  .slice { position: relative; display: grid; grid-template-columns: auto; align-items: center; gap: var(--space-sm); max-width: 100%; padding: var(--space-2xs) var(--space-md); background: var(--color-paper); font-size: var(--text-sm); }
  .slice.on { grid-template-columns: auto auto minmax(0, 1fr) 4.8rem; width: 34rem; }
  .slice input[type='range'] { width: 100%; }
  output { font-weight: 400; font-variant-numeric: tabular-nums; color: var(--color-ink-2); text-align: right; white-space: nowrap; }
  .toggle { display: inline-flex; align-items: center; gap: var(--space-xs); min-height: 40px; cursor: pointer; }
  .toggle input { width: 18px; height: 18px; }
</style>
