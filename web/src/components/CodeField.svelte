<script lang="ts">
  import type { TextParam, Values } from '../lib/ops';
  import type { Checked } from '../lib/own';

  /**
   * GLSL a person types for a shape of their own. It changes the shape only when applied and only if it checks out,
   * so a half-typed line never breaks the preview. Applying measures the slope too, and so does a new size.
   */
  let { param, value, size, slope, id, check, onset, remember }: { param: TextParam; value: string; size: number; slope: number; id: string; /** Missing while the GPU starts. */ check?: (code: string, size: number) => Checked; onset: (v: Values) => void; remember: () => void } = $props();

  let draft = $state(''), error = $state<string>(), shown = '';
  // Undo, a link or another shape puts new code in: the box follows.
  $effect.pre(() => { if (value !== shown) { draft = shown = value; error = undefined; } });
  // The box it is measured in grew or shrank: measure again, without a step of its own to undo.
  $effect(() => {
    const got = check?.(value, size);
    if (got && 'slope' in got && got.slope !== slope) onset({ slope: got.slope });
  });

  function apply() {
    if (!check) { error = 'The preview is still starting.'; return; }
    const got = check(draft, size);
    if ('error' in got) { error = got.error; return; }
    error = undefined;
    if (draft === value && got.slope === slope) return;
    remember();
    shown = draft;
    onset({ [param.key]: draft, slope: got.slope });
  }
  function keys(e: KeyboardEvent) {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); apply(); }
  }
</script>

<div class="field">
  <label for={id}>{param.label}</label>
  <textarea {id} name={id} rows={Math.min(18, Math.max(6, draft.split('\n').length + 1))} spellcheck="false" autocapitalize="off" autocomplete="off" bind:value={draft} onkeydown={keys} aria-describedby="{id}-note" aria-invalid={error !== undefined}></textarea>
  <div class="row">
    <button type="button" class="btn" disabled={draft === value && !error} onclick={apply} aria-keyshortcuts="Control+Enter Meta+Enter">Apply</button>
    <p id="{id}-note" class="note" class:error role={error ? 'alert' : undefined}>
      {#if error}{error}{:else if draft !== value}Not applied yet{:else if slope > 1}Divided by {slope}, as its values grow faster than the distance{:else}A distance in mm, as it should be{/if}
    </p>
  </div>
</div>

<style>
  .field { display: grid; gap: var(--space-xs); font-size: var(--text-sm); color: var(--color-ink-2); }
  textarea { width: 100%; box-sizing: border-box; padding: var(--space-xs) var(--space-sm); border: 1px solid var(--color-muted); border-radius: var(--radius-card); background: var(--color-paper); color: var(--color-ink); font: var(--text-sm)/1.5 var(--font-code); tab-size: 2; resize: vertical; white-space: pre; overflow-x: auto; }
  textarea:hover { border-color: var(--color-ink); }
  textarea[aria-invalid='true'] { border-color: var(--color-error); }
  .row { display: flex; align-items: center; gap: var(--space-sm); }
  .note { margin: 0; color: var(--color-muted); }
  .note.error { color: var(--color-error); }
  @media (pointer: coarse) { textarea { font-size: var(--text-md); } .btn { min-height: 44px; } }
</style>
