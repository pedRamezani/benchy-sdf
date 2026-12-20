<script lang="ts">
  import Icon from './Icon.svelte';

  /** The keys the app takes, behind a button. `?` opens the list too, from anywhere but a text field. */
  const id = $props.id();
  let button = $state<HTMLButtonElement>(), box = $state<HTMLElement>(), place = $state('');
  const mod = /Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘' : 'Ctrl';
  /** Each row: the keys, one group per alternative, and what they do. */
  const GROUPS: { title: string; rows: [string[][], string][] }[] = [
    { title: 'Anywhere', rows: [
      [[[mod, 'Z']], 'Undo'],
      [[[mod, 'Shift', 'Z'], [mod, 'Y']], 'Redo'],
      [[['Tab']], 'The view, then the dots of the open line, then the panel'],
      [[['?']], 'This list']
    ] },
    { title: 'In the view', rows: [
      [[['←', '→', '↑', '↓']], 'Turn the view'],
      [[['+', '−']], 'Zoom']
    ] },
    { title: 'On a dot', rows: [
      [[['←', '→']], 'Its first value, or x'],
      [[['↑', '↓']], 'Its last value, or z'],
      [[['Page Up', 'Page Down']], 'The middle one of three, or y'],
      [[['Shift']], 'With any of them: ten steps'],
      [[['Enter']], 'On the dot of the open shape: rings to turn it, or arms again']
    ] },
    { title: 'On a ring', rows: [
      [[['←', '→', '↑', '↓']], 'Turn by 1°, with Shift by 15°']
    ] },
    { title: 'Lists, menus and the panel edge', rows: [
      [[['↑', '↓'], ['Home', 'End']], 'Move through a list'],
      [[['Enter']], 'Choose'],
      [[['Esc']], 'Close it, back to where you were'],
      [[['←', '→']], 'On the panel edge: wider or narrower, Enter resets it'],
      [[['↑', '↓']], 'On the handle of the phone sheet: raise or lower it']
    ] }
  ];

  // Opens to the side with room, like the lists of Select.
  function opening(e: ToggleEvent) {
    if (e.newState !== 'open') return;
    const b = button!.getBoundingClientRect(), gap = 4, edge = 8, below = innerHeight - b.bottom - gap - edge, above = b.top - gap - edge, down = below >= above;
    place = `${down ? `top:${b.bottom + gap}px` : `bottom:${innerHeight - b.top + gap}px`};max-height:${down ? below : above}px;` +
      (b.left + b.width / 2 < innerWidth / 2 ? `left:${b.left}px` : `right:${document.documentElement.clientWidth - b.right}px`);
  }
  function key(e: KeyboardEvent) {
    const typing = (e.target as HTMLElement).matches('input:not([type=checkbox], [type=radio], [type=range]), textarea, [contenteditable]');
    if (e.key !== '?' || e.metaKey || e.ctrlKey || e.altKey || typing) return;
    e.preventDefault();
    box!.togglePopover();
  }
</script>

<svelte:window onkeydown={key} />

<button bind:this={button} type="button" class="btn" popovertarget="{id}-list" aria-keyshortcuts="?" title="The keys, also with ?"><Icon name="keys" />Keys</button>
<div bind:this={box} id="{id}-list" class="keys" popover="auto" role="dialog" aria-labelledby="{id}-title" style={place} onbeforetoggle={opening}>
  <h2 id="{id}-title">Keys</h2>
  <!-- One table, so the keys and what they do line up in two columns across every group. -->
  <table>
    {#each GROUPS as { title, rows } (title)}
      <tbody>
        <tr><th colspan="2" scope="rowgroup">{title}</th></tr>
        {#each rows as [alternatives, what] (what)}
          <tr>
            <td class="combo">{#each alternatives as keys, n (n)}{#if n}<span class="or">or</span>{/if}<span class="keys-of">{#each keys as k (k)}<kbd>{k}</kbd>{/each}</span>{/each}</td>
            <td>{what}</td>
          </tr>
        {/each}
      </tbody>
    {/each}
  </table>
</div>

<style>
  .keys { position: fixed; inset: auto; width: 30rem; max-width: calc(100% - 16px); margin: 0; padding: var(--space-sm) var(--space-md) var(--space-md); overflow-y: auto; overscroll-behavior: contain; border: 1px solid var(--color-muted); border-radius: var(--radius-card); background: var(--color-paper-2); color: var(--color-ink-2); font-size: var(--text-sm); }
  h2 { font-size: var(--text-md); color: var(--color-ink); text-wrap: balance; }
  table { width: 100%; border-collapse: collapse; }
  th { padding: var(--space-sm) 0 var(--space-2xs); color: var(--color-ink); font-weight: 400; text-align: left; }
  tbody:first-child th { padding-top: var(--space-xs); }
  td { padding: var(--space-2xs) 0; vertical-align: baseline; line-height: 1.35; }
  /* The keys column is as wide as its widest row, so every description starts on the same line. */
  .combo { width: 1%; padding-right: var(--space-lg); white-space: nowrap; }
  tr + tr td { border-top: 1px solid var(--color-rule); }
  .keys-of { display: inline-flex; gap: var(--space-2xs); }
  kbd { display: inline-block; min-width: 1.7em; padding: 0 var(--space-2xs); border: 1px solid var(--color-rule-2); border-radius: 3px; background: var(--color-paper); color: var(--color-ink); font: 400 var(--text-xs)/1.7 var(--font-body); font-variant-numeric: tabular-nums; text-align: center; }
  .or { margin: 0 var(--space-xs); color: var(--color-muted); font-size: var(--text-xs); }
</style>
