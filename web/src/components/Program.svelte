<script lang="ts">
  import { approximate, type Box, boxes, create, GROUPS, isNumber, lines, MAX_OPS, type Model, MODELS, modelWith, type Op, OPS, params, source, stem } from '../lib/ops';
  import { tick } from 'svelte';
  import Control from './Control.svelte';
  import Icon from './Icon.svelte';

  let { ops, base, unit, file, opening, model = $bindable(), remember, onopen, onclose }: { ops: Op[]; base: Box; unit: number; /** Name of the person's own model, if one is open. */ file?: string; opening: boolean; model: Model; remember: () => void; onopen: (f: File) => void; onclose: () => void } = $props();

  let open = $state<Op | undefined>();
  let adding = $state(false);
  const code = $derived(lines(base, ops));
  const before = $derived(boxes(base, ops));
  const rough = $derived(approximate(ops));

  let list = $state<HTMLElement>(), picker = $state<HTMLInputElement>();
  async function add(id: string) {
    remember();
    ops.push(create(id, {}, unit));
    open = ops.at(-1);
    adding = false;
    // Bring its controls into view. Not scrollIntoView(): that would also move the page around the panel.
    await tick();
    const panel = list?.closest('.scroll'), item = list?.lastElementChild;
    if (panel && item) panel.scrollTop += item.getBoundingClientRect().top - panel.getBoundingClientRect().top;
  }
  function set(op: Op, key: string, v: number | string) {
    // Choosing what the other choice already holds swaps the two.
    const param = OPS[op.id].params.find((p) => p.key === key)!;
    if (!isNumber(param) && param.not && op.values[param.not] === v) op.values[param.not] = op.values[key];
    op.values[key] = v;
  }
  function remove(i: number) { remember(); ops.splice(i, 1); }
  function move(i: number, by: number) { remember(); ops.splice(i + by, 0, ...ops.splice(i, 1)); }
</script>

<div class="program">
  <code class="line dim">from benchysdf import {file === undefined ? 'benchy' : 'load'}</code>
  <code class="line dim">shape = (</code>
  <code class="line indent">{source(model, file)}</code>
  <div class="options">
    {#if file === undefined}
    <label><input type="checkbox" name="text" checked={MODELS[model].text} onchange={(e) => { remember(); model = modelWith(e.currentTarget.checked, MODELS[model].filled); }} />Lettering</label>
    <label><input type="checkbox" name="filled" checked={MODELS[model].filled} onchange={(e) => { remember(); model = modelWith(MODELS[model].text, e.currentTarget.checked); }} />Filled solid</label>
    {:else}
      <button type="button" class="btn" disabled={opening} onclick={onclose}>Back to Benchy</button>
    {/if}
    <!-- No `accept`: phones do not know .stl and would grey the files out. -->
    <input bind:this={picker} type="file" name="stl" hidden aria-label="STL file" onchange={(e) => { const f = e.currentTarget.files?.[0]; e.currentTarget.value = ''; if (f) onopen(f); }} />
    <button type="button" class="btn" disabled={opening} onclick={() => picker!.click()}>Open STL</button>
  </div>
  <ol bind:this={list}>
    {#each ops as op, i (op)}
      {@const def = OPS[op.id]}
      <li class:off={!op.on} class:open={open === op}>
        <div class="row">
          <button type="button" class="code" aria-expanded={open === op} aria-label="{def.label}: {code[i]}" onclick={() => (open = open === op ? undefined : op)}>
            <code>{op.on ? '' : '# '}{code[i]}</code>
          </button>
          <button type="button" class="icon" aria-label="Move {def.label} up" disabled={i === 0} onclick={() => move(i, -1)}><Icon name="up" /></button>
          <button type="button" class="icon" aria-label="Move {def.label} down" disabled={i === ops.length - 1} onclick={() => move(i, 1)}><Icon name="down" /></button>
          <button type="button" class="icon" aria-label="Use {def.label}" aria-pressed={op.on} onclick={() => { remember(); op.on = !op.on; }}><Icon name={op.on ? 'on' : 'off'} /></button>
          <button type="button" class="icon" aria-label="Remove {def.label}" onclick={() => remove(i)}><Icon name="remove" /></button>
        </div>
        {#if open === op}
          <div class="controls" onpointerdowncapture={remember} onkeydowncapture={(e) => { if (!e.repeat && e.key.length > 1 && e.key !== 'Tab' && e.key !== 'Shift') remember(); }}>
            <p class="hint">{def.hint}</p>
            {#each params(op.id, unit) as param (param.key)}
              <Control {param} value={op.values[param.key]} id="op{i}-{param.key}" onchange={(v) => set(op, param.key, v)} />
            {/each}
            {#if def.warn?.(op.values, before[i])}<p class="hint" role="status">{def.warn(op.values, before[i])}</p>{/if}
            {#if rough[i]}<p class="hint">After a deformation this preview is approximate. The Python result is measured exactly.</p>{/if}
          </div>
        {/if}
      </li>
    {/each}
  </ol>
  {#if !ops.length}<p class="empty">Nothing applied yet. Each operation you add becomes one line here.</p>{/if}

  {#if adding}
    <div class="menu">
      {#each GROUPS as group (group)}
        <h3>{group}</h3>
        <ul>
          {#each Object.entries(OPS).filter(([, d]) => d.group === group) as [id, def] (id)}
            <li><button type="button" onclick={() => add(id)}><span>{def.label}</span><small>{def.hint}</small></button></li>
          {/each}
        </ul>
      {/each}
    </div>
  {/if}
  <button type="button" class="btn add" aria-expanded={adding} disabled={ops.length >= MAX_OPS} onclick={() => (adding = !adding)}>
    <Icon name={adding ? 'remove' : 'add'} />{adding ? 'Close the list' : ops.length >= MAX_OPS ? `Limit of ${MAX_OPS} reached` : 'Add operation'}
  </button>
  <code class="line dim">)</code>
  <code class="line dim">shape.save({JSON.stringify(stem(file) + '.3mf')})</code>
</div>

<style>
  .program { display: grid; align-content: start; padding-block: var(--space-xs) var(--space-lg); }
  ol, ul { margin: 0; padding: 0; list-style: none; }
  code { font-family: var(--font-code); font-size: var(--text-sm); }
  .line { display: block; padding: var(--space-2xs) var(--space-md); color: var(--color-ink); }
  .dim { color: var(--color-muted); }
  .indent { padding-left: calc(var(--space-md) + var(--space-lg)); }
  .options { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2xs) var(--space-md); padding: 0 var(--space-md) var(--space-xs) calc(var(--space-md) + var(--space-lg)); font-size: var(--text-sm); color: var(--color-ink-2); }
  .options label { display: inline-flex; align-items: center; gap: var(--space-xs); min-height: 36px; cursor: pointer; }
  .options input { width: 18px; height: 18px; margin: 0; }
  ol > li { border-block: 1px solid transparent; }
  ol > li.open { border-color: var(--color-rule); background: var(--color-paper); }
  li.open .code { color: var(--color-accent); }
  .row { display: flex; align-items: stretch; padding-right: var(--space-xs); }
  .code { flex: 1; min-width: 0; min-height: 40px; padding: var(--space-2xs) var(--space-xs) var(--space-2xs) calc(var(--space-md) + var(--space-lg)); border: 0; background: none; color: var(--color-ink); text-align: left; overflow-wrap: anywhere; line-height: 1.4; cursor: pointer; }
  .code:hover { background: var(--color-paper-3); }
  .off .code, li.open.off .code { color: var(--color-muted); }
  .icon { display: grid; place-items: center; flex: none; width: 28px; min-height: 40px; padding: 0; border: 0; border-radius: var(--radius-pill); background: none; color: var(--color-muted); cursor: pointer; }
  .icon:hover { color: var(--color-ink); }
  .icon:active { transform: translateY(1px); }
  .icon:disabled { opacity: 0.35; cursor: not-allowed; }
  .code:focus-visible, .icon:focus-visible, .menu button:focus-visible { outline-offset: -2px; }
  .controls { padding: 0 var(--space-md) var(--space-sm) calc(var(--space-md) + var(--space-lg)); }
  .hint, .empty { font-size: var(--text-sm); color: var(--color-muted); line-height: 1.4; }
  .empty { padding: var(--space-xs) var(--space-md) var(--space-xs) calc(var(--space-md) + var(--space-lg)); }
  .add { margin: var(--space-xs) var(--space-md) var(--space-xs) calc(var(--space-md) + var(--space-lg)); }
  .menu { margin: var(--space-xs) 0; border-block: 1px solid var(--color-rule); background: var(--color-paper); padding-block: var(--space-sm); }
  .menu h3 { padding: var(--space-xs) var(--space-md) var(--space-2xs) calc(var(--space-md) + var(--space-lg)); font-size: var(--text-sm); color: var(--color-ink); letter-spacing: 0; }
  .menu button { display: grid; grid-template-columns: 7.5rem minmax(0, 1fr); gap: var(--space-xs); align-items: baseline; width: 100%; min-height: 36px; padding: var(--space-2xs) var(--space-md) var(--space-2xs) calc(var(--space-md) + var(--space-lg)); border: 0; background: none; color: var(--color-ink-2); font-size: var(--text-sm); text-align: left; cursor: pointer; }
  .menu button:hover { background: var(--color-paper-3); color: var(--color-ink); }
  .menu small { font-size: var(--text-xs); color: var(--color-muted); line-height: 1.35; }
  @media (pointer: coarse) { .icon { width: 40px; min-height: 44px; } .code, .menu button, .options label { min-height: 44px; } }
</style>
