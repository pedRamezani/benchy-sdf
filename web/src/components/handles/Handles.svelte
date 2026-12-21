<script lang="ts">
  import { type Camera, type Frame, look } from '../../lib/camera';
  import { guides } from '../../lib/handles';
  import { outline } from '../../lib/handles/screen';
  import { type Box, type Op, type Pipe, plan, type Source, type Vec3 } from '../../lib/ops';
  import Knobs from './Knobs.svelte';
  import Places from './Places.svelte';

  /** What can be dragged in the preview: the shapes and their Moves, and the dots that set the open operation, over its guide lines. */
  let { base, pipe, unit, cam, frame, aim, selected = $bindable(), turn = $bindable(), remember, hold, release, onfull }: {
    base: Box; pipe: Pipe; unit: number; cam: Camera; frame: Frame; aim: Vec3; selected?: Op | Source; turn: boolean;
    remember: () => void; /** Keep the picture still. */ hold: () => void; release: () => void; onfull: () => void;
  } = $props();

  const view = $derived(look(cam, aim, plan(base, pipe).start));
  // The planes the open operation cuts along and the path it runs on, where they end up after the later operations.
  const guide = $derived(guides(base, pipe, selected));
  const faces = $derived(guide.faces.map((f) => `${outline(view, frame, f)}Z`));
  const curves = $derived(guide.curves.map((c) => outline(view, frame, c)));
  let layer = $state<HTMLElement>(), placing = $state(false), tugging = $state(false);
</script>

<div class="handles" class:held={placing || tugging} bind:this={layer}>
  {#if faces.length || curves.length}
    <svg class="guides" aria-hidden="true">
      {#each faces as d, n (n)}<path class="face" {d} />{/each}
      {#each curves as d, n (n)}<path class="edge" {d} /><path class="line" {d} />{/each}
    </svg>
  {/if}
  <Knobs {base} {pipe} {unit} {view} {frame} {guide} {selected} other={placing} bind:busy={tugging} {remember} {hold} {release} />
  <Places {base} {pipe} {unit} {view} {frame} {layer} bind:selected bind:turn bind:busy={placing} {remember} {hold} {release} {onfull} />
</div>

<style>
  /* What Places, Knobs and their arms draw, so it looks alike. Browsers ignore touch-action on the parts of an SVG, and a phone then takes a drag for scrolling. */
  .handles { position: absolute; inset: 0; isolation: isolate; overflow: clip; pointer-events: none; touch-action: none; }
  .handles :global(svg) { position: absolute; inset: 0; width: 100%; height: 100%; }
  .handles :global(path) { fill: none; }
  /* Under the arms and dots, and nothing to grab. */
  .guides { pointer-events: none; }
  .face { fill: var(--color-accent); fill-opacity: 0.12; stroke: var(--color-accent); stroke-width: 1.5; stroke-linejoin: round; }
  .handles :global(.part) { pointer-events: auto; cursor: grab; }
  .handles :global(.grip) { stroke: transparent; stroke-width: 24; stroke-linecap: round; pointer-events: stroke; }
  .handles :global(.edge) { stroke: var(--color-paper); stroke-width: 6; }
  .handles :global(.line) { stroke: var(--color-accent); stroke-width: 2; }
  .handles :global(.tip) { fill: var(--color-accent); stroke: var(--color-paper); stroke-width: 2; }
  .handles :global(:is(.part:hover, .part.on) .line) { stroke-width: 4; }
  .handles :global(text) { fill: var(--color-ink); stroke: var(--color-paper); stroke-width: 4; paint-order: stroke; font-family: var(--font-body); font-size: var(--text-sm); text-anchor: middle; dominant-baseline: central; user-select: none; }
  /* The button is larger than what it shows, so a finger finds it. Over the arms that start at it. */
  .handles :global(.dot) { position: absolute; z-index: var(--z-base); left: -14px; top: -14px; display: grid; place-items: center; width: 28px; height: 28px; padding: 0; border: 0; border-radius: var(--radius-pill); background: none; pointer-events: auto; cursor: grab; touch-action: none; }
  .handles :global(.dot::before) { content: ""; width: 10px; height: 10px; border: 2px solid var(--color-paper); border-radius: var(--radius-pill); background: var(--color-ink); box-shadow: 0 0 0 1px var(--color-ink); }
  .handles :global(.dot.open::before) { background: var(--color-accent); box-shadow: 0 0 0 1px var(--color-accent); }
  .handles :global(.dot:hover::before) { width: 14px; height: 14px; }
  .held, .held :global(:is(.part, .dot)) { cursor: grabbing; }
  @media (pointer: coarse) {
    .handles :global(.dot:not(.turning)) { left: -22px; top: -22px; width: 44px; height: 44px; }
    .handles :global(.dot::before) { width: 14px; height: 14px; }
    .handles :global(.grip) { stroke-width: 36; }
  }
</style>
