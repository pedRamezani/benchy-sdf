<script lang="ts" generics="T extends string | number">
  import Icon, { type IconName } from './Icon.svelte';

  /**
   * `shown` is the text while `value` is none of the options. An option's `icon` shows before its label. `bare` shows only
   * the arrow, for a list that belongs to the button next to it; the label and value are still read out.
   */
  let { label, hideLabel = false, bare = false, disabled = false, value, options, shown = '', onchange }: { label: string; hideLabel?: boolean; bare?: boolean; disabled?: boolean; value: T | undefined; options: { value: T; label: string; icon?: IconName }[]; shown?: string; onchange: (v: T) => void } = $props();

  const id = $props.id();
  let button = $state<HTMLButtonElement>(), list = $state<HTMLUListElement>();
  let open = $state(false), active = $state(0), place = $state('');
  let typed = '', typedAt = 0;
  const current = $derived(options.findIndex((o) => o.value === value));

  // The list is a popover, so neither the sheet nor the panel can cut it off. It opens to the side with room.
  function opening(e: ToggleEvent) {
    // Set here and not on `toggle`, which comes too late for fast typing.
    open = e.newState === 'open';
    if (!open) return;
    const b = button!.getBoundingClientRect(), gap = 4, edge = 8;
    const below = innerHeight - b.bottom - gap - edge, above = b.top - gap - edge;
    const down = below >= options.length * (matchMedia('(pointer: coarse)').matches ? 44 : 36) + 10 || below >= above;
    place = `${down ? `top:${b.bottom + gap}px` : `bottom:${innerHeight - b.top + gap}px`};max-height:${down ? below : above}px;min-width:${b.width}px;` +
      (b.left + b.width / 2 < innerWidth / 2 ? `left:${b.left}px` : `right:${document.documentElement.clientWidth - b.right}px`);
    active = Math.max(0, current);
  }
  function choose(i: number) {
    list!.hidePopover();
    if (i !== current) onchange(options[i].value);
  }
  function go(i: number) {
    active = Math.min(options.length - 1, Math.max(0, i));
    list!.children[active].scrollIntoView({ block: 'nearest' });
  }
  function key(e: KeyboardEvent) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const steps: Record<string, number> = { ArrowDown: active + 1, ArrowUp: active - 1, Home: 0, End: options.length - 1 };
    if (e.key === 'Tab') { if (open) list!.hidePopover(); return; }
    if (e.key === 'Enter' || e.key === ' ') { if (open) choose(active); else list!.showPopover(); }
    // Up and down open it at the current option, Home and End at the first and last.
    else if (e.key in steps) { if (!open) list!.showPopover(); if (open || e.key === 'Home' || e.key === 'End') go(steps[e.key]); }
    else if (e.key.length === 1) {
      typed = e.timeStamp - typedAt < 600 ? typed + e.key.toLowerCase() : e.key.toLowerCase();
      typedAt = e.timeStamp;
      const hit = options.findIndex((o) => o.label.toLowerCase().startsWith(typed));
      if (hit < 0) return;
      if (!open) list!.showPopover();
      go(hit);
    } else return;
    e.preventDefault();
  }
  function away(e: Event) { if (open && e.target !== list) list!.hidePopover(); }
</script>

<svelte:window onresize={away} onscrollcapture={away} />

<div class="field">
  <span id="{id}-label" class:visually-hidden={hideLabel || bare}>{label}</span>
  <button bind:this={button} type="button" class="select" class:bare {disabled} role="combobox" aria-haspopup="listbox" aria-expanded={open} aria-controls="{id}-list" aria-labelledby="{id}-label {id}-value" aria-activedescendant={open ? `${id}-${active}` : undefined} popovertarget="{id}-list" onkeydown={key} onkeyup={(e) => { if (e.key === ' ') e.preventDefault(); }}>
    <span class="value" class:visually-hidden={bare}>
      <span id="{id}-value" class="label">{#if options[current]?.icon}<Icon name={options[current].icon} />{/if}{options[current]?.label ?? shown}</span>
      <!-- Holds the width of the longest option, so the bar does not shift with each choice. -->
      {#each options as o (o.value)}<span class="room label" aria-hidden="true">{#if o.icon}<Icon name={o.icon} />{/if}{o.label}</span>{/each}
    </span>
    <Icon name="down" />
  </button>
  <ul bind:this={list} id="{id}-list" popover="auto" role="listbox" aria-labelledby="{id}-label" style={place} onbeforetoggle={opening} ontoggle={() => { if (open) go(active); }}>
    {#each options as o, i (o.value)}
      <!-- The keyboard is handled on the button, which keeps the focus. -->
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <li id="{id}-{i}" role="option" aria-selected={i === current} class:active={i === active} onclick={() => choose(i)} onpointermove={() => (active = i)}>
        <span class="label">{#if o.icon}<Icon name={o.icon} />{/if}{o.label}</span>{#if i === current}<Icon name="check" />{/if}
      </li>
    {/each}
  </ul>
</div>

<style>
  .field { display: inline-flex; align-items: center; gap: var(--space-xs); font-size: var(--text-sm); color: var(--color-muted); }
  .select { display: inline-flex; align-items: center; gap: var(--space-xs); min-height: 36px; padding: 0 var(--space-xs) 0 var(--space-sm); border: 1px solid var(--color-muted); border-radius: var(--radius-card); background: var(--color-paper-2); color: var(--color-ink); font-size: var(--text-sm); text-align: left; white-space: nowrap; cursor: pointer; }
  .select:hover, .select[aria-expanded='true'] { border-color: var(--color-ink); }
  .select:disabled { opacity: 0.55; cursor: not-allowed; }
  .bare { padding: 0 var(--space-xs); }
  .value { display: grid; }
  .value > span { grid-area: 1 / 1; }
  .room { visibility: hidden; }
  .label { display: inline-flex; align-items: center; gap: var(--space-xs); }
  ul { position: fixed; inset: auto; margin: 0; padding: var(--space-2xs); overflow-y: auto; overscroll-behavior: contain; border: 1px solid var(--color-muted); border-radius: var(--radius-card); background: var(--color-paper-2); color: var(--color-ink-2); font-size: var(--text-sm); list-style: none; }
  li { display: flex; align-items: center; justify-content: space-between; gap: var(--space-md); min-height: 36px; padding: 0 var(--space-xs); border-radius: 2px; white-space: nowrap; cursor: pointer; user-select: none; }
  li.active { background: var(--color-paper-3); color: var(--color-ink); }
  li[aria-selected='true'] { color: var(--color-ink); font-weight: 400; }
  @media (pointer: coarse) { .select, li { min-height: 44px; } .select, ul { font-size: var(--text-md); } }
</style>
