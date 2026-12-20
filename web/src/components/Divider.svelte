<script lang="ts">
  /** The line between the preview and the panel, which can be dragged, or moved with the arrow keys, to resize the panel. */
  let { panel, least, most, reset, onwiden }: { panel: number; least: number; most: number; /** The width a double click or Enter gives it. */ reset: number; onwiden: (to: number) => void } = $props();

  let pull = $state<number>();
  function pulled(e: KeyboardEvent) {
    const to: Partial<Record<string, number>> = { ArrowLeft: panel + 24, ArrowRight: panel - 24, Home: least, End: most, Enter: reset };
    const go = to[e.key];
    if (go !== undefined) { e.preventDefault(); onwiden(go); }
  }
</script>

<!-- A separator that can be moved is a control; Svelte's rules only know the static kind. -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
<div
  class="divider" class:held={pull !== undefined} role="separator" tabindex="0" aria-orientation="vertical" aria-label="Width of the Python panel" aria-valuenow={panel} aria-valuemin={least} aria-valuemax={most} title="Drag to resize, double-click to reset"
  onpointerdown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); pull = panel + e.clientX; }}
  onpointermove={(e) => { if (pull !== undefined) onwiden(pull - e.clientX); }}
  onlostpointercapture={() => (pull = undefined)}
  ondblclick={() => onwiden(reset)}
  onkeydown={pulled}
></div>

<style>
  /* Wider than the line it sits on, so it is easy to grab. */
  .divider { position: absolute; top: 0; bottom: 0; right: calc(var(--panel) - 6px); z-index: var(--z-base); width: 12px; cursor: col-resize; touch-action: none; }
  .divider::before { content: ""; position: absolute; inset: 0 5px; }
  .divider::after { content: ""; position: absolute; top: 50%; left: 4px; width: 4px; height: 40px; margin-top: -20px; border-radius: var(--radius-pill); background: var(--color-muted); }
  .divider:hover::before, .divider.held::before { background: var(--color-muted); }
  .divider:hover::after, .divider.held::after { background: var(--color-ink); }
  .divider:focus-visible { outline-offset: -2px; }
  @media (pointer: coarse) { .divider { right: calc(var(--panel) - 12px); width: 24px; } .divider::before { inset: 0 11px; } .divider::after { left: 10px; } }
</style>
