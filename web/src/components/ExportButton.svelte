<script lang="ts">
  import { isSlicer, KEEP_MINUTES, SLICERS, type Target } from '../lib/slicers';
  import Icon from './Icon.svelte';
  import Select from './Select.svelte';

  /**
   * The export button and, on its arrow, what it makes. While it works, `busy` (0 to 1) fills a ring round a cross,
   * and pressing it calls `oncancel`; `uploading` has no measure, so the ring turns instead. `short` leaves out the verb
   * ("3MF" for "Download 3MF", "Orca" for "Open in OrcaSlicer") where the bar has no room; the full words stay its name for screen readers.
   */
  let { target, options, busy, uploading, disabled, short = false, onchoose, onsend, oncancel }: {
    target: Target; short?: boolean; options: { value: Target; label: string; icon?: 'download' | 'layers' }[]; busy: number; uploading: boolean; disabled: boolean;
    onchoose: (t: Target) => void; onsend: () => void; oncancel: () => void;
  } = $props();

  const action = $derived(isSlicer(target) ? `Open in ${SLICERS[target].name}` : `Download ${target.toUpperCase()}`);
  const shown = $derived(short ? (isSlicer(target) ? SLICERS[target].short : target.toUpperCase()) : action);
  const doing = $derived(uploading ? 'uploading' : `meshing, ${Math.round(busy * 100)}%`);
  // Circumference of the ring, r = 9 in the 24 unit box.
  const ROUND = 2 * Math.PI * 9;
</script>

<div class="split">
  <button type="button" class="btn btn--primary main" class:working={busy > 0} aria-busy={busy > 0} {disabled}
    aria-label={busy ? `Cancel export, ${doing}` : short ? action : undefined}
    title={busy ? 'Cancel' : isSlicer(target) ? `Uploads the mesh for ${KEEP_MINUTES} minutes so ${SLICERS[target].name} can fetch it` : undefined}
    onclick={() => (busy ? oncancel() : onsend())}>
    {#if busy}
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
        <circle cx="12" cy="12" r="9" opacity="0.3" />
        <circle class="ring" class:spin={uploading} cx="12" cy="12" r="9" stroke-dasharray="{(uploading ? 0.3 : busy) * ROUND} {ROUND}" />
        <path d="M15 9l-6 6M9 9l6 6" />
      </svg>
    {:else}
      <Icon name={isSlicer(target) ? 'layers' : 'download'} />
    {/if}
    <!-- Both words hold their place, so the button keeps its width when pointing at it says Cancel. -->
    <span class="words"><span class="action">{shown}</span><span class="cancel" aria-hidden="true">Cancel</span></span>
  </button>
  <Select label="Export" bare disabled={disabled || busy > 0} value={target} {options} onchange={onchoose} />
</div>

<style>
  .split { display: inline-flex; align-items: stretch; }
  .main { border-radius: var(--radius-pill) 0 0 var(--radius-pill); padding-right: var(--space-sm); }
  /* The arrow is the other end of the same pill, a step darker so the two parts read apart. */
  .split :global(.select) { height: 100%; border: 0; border-left: 1px solid color-mix(in srgb, var(--color-accent-ink) 35%, transparent); border-radius: 0 var(--radius-pill) var(--radius-pill) 0; background: var(--color-accent); color: var(--color-accent-ink); padding: 0 var(--space-sm) 0 var(--space-xs); }
  .split :global(.select:hover:not(:disabled)), .split :global(.select[aria-expanded='true']) { background: var(--color-accent-hi); }
  /* Stays the colour of the pill while an export runs; only the arrow says it cannot be used. */
  .split :global(.select:disabled) { opacity: 1; }
  .split :global(.select:disabled svg) { opacity: 0.4; }
  .words { display: grid; }
  .words > span { grid-area: 1 / 1; }
  .cancel { visibility: hidden; }
  .working:is(:hover, :focus-visible) .action { visibility: hidden; }
  .working:is(:hover, :focus-visible) .cancel { visibility: visible; }
  .ring { transform: rotate(-90deg); transform-origin: center; transition: stroke-dasharray var(--dur-short) linear; }
  .spin { animation: spin 0.9s linear infinite; }
  @keyframes spin { to { transform: rotate(270deg); } }
  @media (prefers-reduced-motion: reduce) { .spin { animation: none; } }
</style>
