<script lang="ts">
  import { fileName } from '../lib/ops';

  /**
   * The name the result is saved as, beside the button that saves it, ending in what that button makes. Uploads to a
   * slicer keep the default name, so a typed one stays on the device. The Python prints the same name.
   * `fallback` is the name of the definition, used while nothing is typed; typing it again goes back to following it.
   */
  let { name, fallback, ext, onname }: { name: string; fallback: string; /** What the export button makes, such as 3mf. */ ext: string; /** A new name, or empty for the fallback. */ onname: (v: string) => void } = $props();

  const id = $props.id();
  let typed = $state<string>();
  const shown = $derived(typed ?? name);
  // Each letter goes to the Python as it is typed, made safe; the box keeps the letters as typed until it is left.
  let before = '';
  const send = (text: string) => { const v = fileName(text); onname(v === fallback ? '' : v); };
</script>

<div class="field">
  <label for="{id}-name">File</label>
  <label class="box" for="{id}-name">
    <!-- The hidden copy of the text gives the field its width, so ".stl" follows the name closely. -->
    <span class="fit" data-text={shown || fallback}><input id="{id}-name" name="file-name" size="1" aria-label="File name, saved as {ext.toUpperCase()}" type="text" value={shown} placeholder={fallback} spellcheck="false" autocomplete="off" autocapitalize="off"
      onfocus={() => (before = name)}
      oninput={(e) => { typed = e.currentTarget.value; send(typed); }}
      onchange={(e) => { typed = undefined; e.currentTarget.value = name; }}
      onkeydown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); else if (e.key === 'Escape') { send(before); typed = undefined; e.currentTarget.value = name; e.currentTarget.blur(); } }} /></span>
    <span class="ext" aria-hidden="true">.{ext}</span>
  </label>
</div>

<style>
  .field { display: inline-flex; align-items: center; gap: var(--space-xs); font-size: var(--text-sm); color: var(--color-muted); }
  /* Drawn like the Detail select beside it, with the extension inside the box so it reads as one file name. */
  .box { display: inline-flex; align-items: center; min-height: 36px; padding: 0 var(--space-sm); border: 1px solid var(--color-muted); border-radius: var(--radius-card); background: var(--color-paper-2); color: var(--color-ink); cursor: text; }
  .box:hover { border-color: var(--color-ink); }
  .box:focus-within { outline: 2px solid var(--color-accent); outline-offset: 1px; }
  .fit { display: inline-grid; max-width: 24ch; }
  .fit::after { content: attr(data-text); grid-area: 1 / 1; visibility: hidden; white-space: pre; overflow: hidden; }
  input { grid-area: 1 / 1; width: 100%; min-width: 3ch; text-overflow: ellipsis; padding: 0; border: 0; background: none; color: inherit; font: inherit; }
  input:focus { outline: none; }
  .ext { color: var(--color-muted); }
  @media (pointer: coarse) { .box { min-height: 44px; } .field { font-size: var(--text-md); } }
</style>
