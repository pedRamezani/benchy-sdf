<script lang="ts" module>
  import type { Model, Op, Pipe, Source } from '../lib/ops';
  import type { Checked } from '../lib/own';
  /** What all levels of nesting share. */
  export interface Desk {
    open: Op | Source | undefined; adding: Pipe | undefined; model: Model;
    readonly unit: number; readonly file?: string; readonly wrap: number; readonly opening: boolean; readonly whole: Pipe;
    /** What the sources defined above `shape = (` are called, by slot. */
    readonly names: Map<number, string>;
    remember: () => void; onopen: (f: File) => void; onclose: () => void;
    /** Checks a shape's own GLSL on the GPU; missing while it starts. */
    readonly check?: (code: string, size: number) => Checked;
  }
</script>

<script lang="ts">
  import { tick } from 'svelte';
  import { closing, comma, count, create, GROUPS, head, isChoice, isNumber, isText, MAX_OPS, MODELS, modelWith, OPS, params, type Plan, shape, SHAPES, source } from '../lib/ops';
  import { dragHint } from '../lib/handles';
  import { heat, hot } from '../lib/hot.svelte';
  import Code from './Code.svelte';
  import CodeField from './CodeField.svelte';
  import Control from './Control.svelte';
  import Icon from './Icon.svelte';
  import Select from './Select.svelte';
  import Steps from './Steps.svelte';

  /** A source and its operations. Inside an operation that joins two shapes this shows the second one. */
  let { pipe, plan, desk, depth = 0 }: { pipe: Pipe; plan: Plan; desk: Desk; depth?: number } = $props();

  const uid = $props.id();
  const last = $derived(depth ? comma(plan) : undefined);
  const name = $derived(pipe.source.id === 'model' ? (desk.file ?? 'Benchy') : SHAPES[pipe.source.id].label);
  const adding = $derived(desk.adding === pipe), full = $derived(count(desk.whole) >= MAX_OPS);
  const short = (s: string) => (s.length > 20 ? `${s.slice(0, 18)}…` : s);

  let list = $state<HTMLElement>(), picker = $state<HTMLInputElement>(), menu = $state<HTMLElement>(), adder = $state<HTMLButtonElement>();
  const toggle = (what: Op | Source) => (desk.open = desk.open === what ? undefined : what);
  async function add(id: string) {
    desk.remember();
    pipe.ops.push(create(id, {}, desk.unit, undefined, plan.box));
    const op = pipe.ops.at(-1)!;
    // The second shape has to be sized and placed first.
    desk.open = op.other?.source ?? op;
    desk.adding = undefined;
    // Bring its controls into view. Not scrollIntoView(): that would also move the page around the panel.
    await tick();
    const panel = list?.closest('.scroll'), item = list?.lastElementChild;
    if (panel && item) panel.scrollTop += item.getBoundingClientRect().top - panel.getBoundingClientRect().top;
    // The list it was chosen from is gone, so the focus goes to the new line.
    item?.querySelector<HTMLElement>('.code')?.focus({ preventScroll: true });
  }
  /** Opens or closes the list of operations. It opens above its button, so the focus goes into it. */
  async function listing(open: boolean) {
    desk.adding = open ? pipe : undefined;
    await tick();
    if (open) menu?.querySelector('button')?.focus();
  }
  /** Up and down move through the list, Home and End to its ends, Escape closes it and goes back to its button. */
  function roam(e: KeyboardEvent) {
    const all = [...(menu?.querySelectorAll('button') ?? [])], at = all.indexOf(document.activeElement as HTMLButtonElement);
    const to: Partial<Record<string, number>> = { ArrowDown: Math.min(all.length - 1, at + 1), ArrowUp: Math.max(0, at - 1), Home: 0, End: all.length - 1 };
    if (e.key === 'Escape') { e.preventDefault(); desk.adding = undefined; adder?.focus(); return; }
    const go = to[e.key];
    if (go === undefined || e.metaKey || e.ctrlKey || e.altKey) return;
    e.preventDefault();
    all[go].focus();
  }
  function set(op: Op, key: string, v: number | string) {
    // Choosing what the other choice already holds swaps the two.
    const param = OPS[op.id].params.find((p) => p.key === key)!;
    if (isChoice(param) && param.not && op.values[param.not] === v) op.values[param.not] = op.values[key];
    op.values[key] = v;
  }
  function start(id: string) {
    desk.remember();
    pipe.source = shape(id, {}, desk.unit);
    desk.open = pipe.source;
  }
  function remove(i: number) { desk.remember(); pipe.ops.splice(i, 1); }
  function move(i: number, by: number) { desk.remember(); pipe.ops.splice(i + by, 0, ...pipe.ops.splice(i, 1)); }
  const edits = {
    onpointerdowncapture: () => desk.remember(),
    onkeydowncapture: (e: KeyboardEvent) => { if (!e.repeat && e.key.length > 1 && e.key !== 'Tab' && e.key !== 'Shift') desk.remember(); }
  };
</script>

<div class="steps" style:--depth={Math.min(depth, 5)}>
  <div class="source" class:open={desk.open === pipe.source}>
    <button type="button" class="code" aria-expanded={desk.open === pipe.source} aria-label="{name}: {source(plan.source, desk.model, desk.file, desk.wrap, desk.names.get(plan.slot))}" onclick={() => toggle(pipe.source)}>
      <Code text={source(plan.source, desk.model, desk.file, desk.wrap, desk.names.get(plan.slot)) + (last === -1 ? ',' : '')} />
    </button>
    {#if !depth || desk.open === pipe.source}
      <div class="options">
        <Select label={depth ? 'Shape' : 'Start from'} value={pipe.source.id} options={[{ value: 'model', label: short(desk.file ?? 'Benchy') }, ...Object.entries(SHAPES).map(([value, { label }]) => ({ value, label }))]} onchange={start} />
        {#if pipe.source.id === 'model' && desk.file === undefined}
          <label><input type="checkbox" name="text" checked={MODELS[desk.model].text} onchange={(e) => { desk.remember(); desk.model = modelWith(e.currentTarget.checked, MODELS[desk.model].filled); }} />Lettering</label>
          <label><input type="checkbox" name="filled" checked={MODELS[desk.model].filled} onchange={(e) => { desk.remember(); desk.model = modelWith(MODELS[desk.model].text, e.currentTarget.checked); }} />Filled solid</label>
        {/if}
        {#if !depth}
          {#if desk.file !== undefined}<button type="button" class="btn" disabled={desk.opening} onclick={desk.onclose}>Back to Benchy</button>{/if}
          <!-- No `accept`: phones do not know .stl and would grey the files out. -->
          <input bind:this={picker} type="file" name="stl" hidden aria-label="STL file" onchange={(e) => { const f = e.currentTarget.files?.[0]; e.currentTarget.value = ''; if (f) desk.onopen(f); }} />
          <button type="button" class="btn" disabled={desk.opening} onclick={() => picker!.click()}><Icon name="open" />Open STL</button>
        {/if}
      </div>
    {/if}
    {#if desk.open === pipe.source && SHAPES[pipe.source.id]}
      <div class="controls" {...edits}>
        {#each params(pipe.source.id, desk.unit).filter((p) => !isNumber(p) || !p.when || p.when(pipe.source.values)) as param (param.key)}
          {#if isText(param)}
            <CodeField {param} value={String(pipe.source.values[param.key])} size={Number(pipe.source.values.size)} slope={Number(pipe.source.values.slope)} id="{uid}-{param.key}" check={desk.check} remember={desk.remember} onset={(v) => Object.assign(pipe.source.values, v)} />
          {:else}
            <Control {param} remember={desk.remember} value={pipe.source.values[param.key]} id="{uid}-{param.key}" onchange={(v) => (pipe.source.values[param.key] = v)} />
          {/if}
        {/each}
      </div>
    {/if}
  </div>

  <ol bind:this={list}>
    {#each plan.stages as stage, i (pipe.ops[i])}
      {@const op = pipe.ops[i]}
      {@const def = OPS[op.id]}
      {@const open = desk.open === op}
      {@const code = head(stage) + (i === last && !op.other ? ',' : '')}
      <li class:off={!op.on}>
        <div class="step" class:open>
          <div class="row">
            <button type="button" class="code" aria-expanded={open} aria-label="{def.label}: {code}" onclick={() => toggle(op)}>
              <Code text={(op.on ? '' : '# ') + code} />
            </button>
            <button type="button" class="icon" aria-label="Move {def.label} up" disabled={i === 0} onclick={() => move(i, -1)}><Icon name="up" /></button>
            <button type="button" class="icon" aria-label="Move {def.label} down" disabled={i === pipe.ops.length - 1} onclick={() => move(i, 1)}><Icon name="down" /></button>
            <button type="button" class="icon" aria-label="Use {def.label}" aria-pressed={op.on} onclick={() => { desk.remember(); op.on = !op.on; }}><Icon name={op.on ? 'on' : 'off'} /></button>
            <button type="button" class="icon" aria-label="Remove {def.label}" onclick={() => remove(i)}><Icon name="remove" /></button>
          </div>
          {#if open || (op.other && desk.open === op.other.source)}
            <div class="controls" {...edits}>
              {#if open}<p class="hint">{def.hint}</p>{/if}
              {#if open && op.on && dragHint(op, stage.before, stage.after)}<p class="hint">{dragHint(op, stage.before, stage.after)}</p>{/if}
              {#each params(op.id, desk.unit).filter((p) => !isNumber(p) || !p.when || p.when(op.values)) as param (param.key)}
                <Control {param} remember={desk.remember} value={op.values[param.key]} id="{uid}-op{i}-{param.key}" onchange={(v) => set(op, param.key, v)}
                  hot={hot.op === op && hot.keys.includes(param.key)} onhover={(on) => heat(on ? op : undefined, [param.key])} />
              {/each}
              {#if stage.rough.some(Boolean)}<p class="hint">After a deformation, sharp edges can be a few tenths of a mm off in this preview. The Python result is measured exactly.</p>{/if}
              {#if def.warn?.(op.values, stage.before)}<p class="hint" role="status">{def.warn(op.values, stage.before)}</p>{/if}
            </div>
          {/if}
        </div>
        {#if op.other && stage.other}
          <div role="group" aria-label="{def.label}: second shape">
            <Steps pipe={op.other} plan={stage.other} {desk} depth={depth + 1} />
          </div>
          {#each closing(stage) as text (text)}
            <div class="closing" class:deeper={text !== ')'}><Code text={(op.on ? '' : '# ') + text + (i === last && text === ')' ? ',' : '')} /></div>
          {/each}
        {/if}
      </li>
    {/each}
  </ol>
  {#if !depth && !pipe.ops.length}<p class="empty">Nothing applied yet. Each operation you add becomes one line here.</p>{/if}

  {#if adding}
    <!-- The keys are handled here for the buttons inside, which keep their own. -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="menu" bind:this={menu} onkeydown={roam}>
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
  <button bind:this={adder} type="button" class="add {depth ? 'small' : 'btn'}" aria-expanded={adding} disabled={full && !adding} onclick={() => void listing(!adding)}>
    <Icon name={adding ? 'remove' : 'add'} />{adding ? 'Close the list' : full ? `Limit of ${MAX_OPS} reached` : depth ? `Add to ${short(name)}` : 'Add operation'}
  </button>
</div>

<style>
  .steps { display: grid; grid-template-columns: minmax(0, 1fr); --in: calc(var(--space-md) + var(--space-lg) + var(--depth) * var(--space-md)); }
  ol, ul { margin: 0; padding: 0; list-style: none; }
  .options { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2xs) var(--space-md); padding: 0 var(--space-md) var(--space-xs) var(--in); font-size: var(--text-sm); color: var(--color-ink-2); }
  .options label { display: inline-flex; align-items: center; gap: var(--space-xs); min-height: 36px; cursor: pointer; }
  .options input { width: 18px; height: 18px; margin: 0; }
  .source, .step { border-block: 1px solid transparent; }
  .open { border-color: var(--color-rule); background: var(--color-paper); }
  .open .code { color: var(--color-accent); --code-value: currentColor; --code-mark: currentColor; }
  .source { display: grid; }
  .row { display: flex; align-items: stretch; padding-right: var(--space-xs); }
  .code { flex: 1; min-width: 0; min-height: 40px; padding: var(--space-2xs) var(--space-xs) var(--space-2xs) var(--in); border: 0; background: none; color: var(--color-ink); text-align: left; overflow-wrap: anywhere; line-height: 1.4; cursor: pointer; }
  .code:hover { background: var(--color-paper-3); }
  .off :global(.code), .off .open .code { color: var(--color-muted); }
  .closing { display: block; padding: var(--space-2xs) var(--space-md) var(--space-2xs) var(--in); color: var(--color-ink); }
  .closing.deeper { padding-left: calc(var(--in) + var(--space-md)); }
  .off .closing { color: var(--color-muted); }
  .icon { display: grid; place-items: center; flex: none; width: 28px; min-height: 40px; padding: 0; border: 0; border-radius: var(--radius-pill); background: none; color: var(--color-muted); cursor: pointer; }
  .icon:hover { color: var(--color-ink); }
  .icon:active { transform: translateY(1px); }
  .icon:disabled { opacity: 0.35; cursor: not-allowed; }
  .code:focus-visible, .icon:focus-visible, .menu button:focus-visible, .small:focus-visible { outline-offset: -2px; }
  .controls { padding: 0 var(--space-md) var(--space-sm) var(--in); }
  .hint, .empty { font-size: var(--text-sm); color: var(--color-muted); line-height: 1.4; }
  .empty { padding: var(--space-xs) var(--space-md) var(--space-xs) var(--in); }
  .add.btn { margin: var(--space-xs) var(--space-md) var(--space-xs) var(--in); }
  .small { display: flex; align-items: center; gap: var(--space-xs); min-height: 36px; padding: 0 var(--space-md) 0 var(--in); border: 0; background: none; color: var(--color-muted); font-size: var(--text-sm); text-align: left; cursor: pointer; }
  .small:hover { color: var(--color-ink); background: var(--color-paper-3); }
  .small:disabled { opacity: 0.6; cursor: not-allowed; }
  .menu { margin: var(--space-xs) 0; border-block: 1px solid var(--color-rule); background: var(--color-paper); padding-block: var(--space-sm); }
  .menu h3 { padding: var(--space-xs) var(--space-md) var(--space-2xs) var(--in); font-size: var(--text-sm); color: var(--color-ink); letter-spacing: 0; }
  .menu button { display: grid; grid-template-columns: 7.5rem minmax(0, 1fr); gap: var(--space-xs); align-items: baseline; width: 100%; min-height: 36px; padding: var(--space-2xs) var(--space-md) var(--space-2xs) var(--in); border: 0; background: none; color: var(--color-ink-2); font-size: var(--text-sm); text-align: left; cursor: pointer; }
  .menu button:hover { background: var(--color-paper-3); color: var(--color-ink); }
  .menu small { font-size: var(--text-xs); color: var(--color-muted); line-height: 1.35; }
  @media (pointer: coarse) { .icon { width: 40px; min-height: 44px; } .code, .menu button, .options label, .small { min-height: 44px; } }
</style>
