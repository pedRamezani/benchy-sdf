<script lang="ts">
  import { isChoice, isNumber, type Param } from '../lib/ops';
  import { wheel } from '../lib/wheel';
  import Select from './Select.svelte';

  /** More choices than fit side by side in the panel go in a list. */
  const SIDE_BY_SIDE = 4;

  let { param, value, id, onchange, remember, hot = false, onhover }: { param: Param; value: number | string; id: string; onchange: (v: number | string) => void; remember: () => void; /** A handle in the view that sets it is under the pointer. */ hot?: boolean; onhover?: (on: boolean) => void } = $props();
  const enter = () => onhover?.(true), leave = () => onhover?.(false);

  function typed(e: Event & { currentTarget: HTMLInputElement }) {
    if (!isNumber(param)) return;
    const v = e.currentTarget.valueAsNumber;
    if (Number.isFinite(v)) onchange(Math.min(param.max, Math.max(param.min, v)));
    e.currentTarget.value = String(value);
  }
  function scrolled(by: number, first: boolean) {
    if (!isNumber(param)) return;
    if (first) remember();
    onchange(Number(Math.min(param.max, Math.max(param.min, Number(value) + by * param.step)).toPrecision(9)));
  }
</script>

{#if isNumber(param)}
  <div class="control" class:hot role="group" aria-label={param.label} onpointerenter={enter} onpointerleave={leave} onfocusin={enter} onfocusout={leave}>
    <label for={id}>{param.label}</label>
    <input {id} name={id} type="range" min={param.min} max={param.max} step={param.step} {value} oninput={(e) => onchange(e.currentTarget.valueAsNumber)} />
    <span class="reading">
      <input {@attach wheel(scrolled)} type="number" name="{id}-value" aria-label="{param.label}, exact value" min={param.min} max={param.max} step={param.step} {value} onchange={typed} />
      <span aria-hidden="true">{param.unit.trim()}</span>
    </span>
  </div>
{:else if isChoice(param) && param.options.length > SIDE_BY_SIDE}
  <div class="control list" class:hot role="group" aria-label={param.label} onpointerenter={enter} onpointerleave={leave} onfocusin={enter} onfocusout={leave}>
    <span class="name" aria-hidden="true">{param.label}</span>
    <Select label={param.label} hideLabel {value} options={param.options.map((o) => ({ value: o, label: param.names?.[o] ?? o }))} onchange={(v) => onchange(v)} />
  </div>
{:else if isChoice(param)}
  <fieldset class="control" class:hot onpointerenter={enter} onpointerleave={leave} onfocusin={enter} onfocusout={leave}>
    <legend>{param.label}</legend>
    <div class="seg">
      {#each param.options as option (option)}
        <input type="radio" name={id} id="{id}-{option}" value={option} checked={value === option} onchange={() => onchange(option)} />
        <label for="{id}-{option}">{param.names?.[option] ?? option}</label>
      {/each}
    </div>
  </fieldset>
{/if}

<style>
  .control { display: grid; grid-template-columns: 5.5rem minmax(0, 1fr) 6rem; align-items: center; gap: var(--space-xs); min-height: 40px; margin: 0; padding: 0; border: 0; font-size: var(--text-sm); color: var(--color-ink-2); }
  /* What a handle in the view sets, while the pointer is on it. */
  .control.hot label, .control.hot legend, .control.hot .name { color: var(--color-accent); }
  .control.list { grid-template-columns: 5.5rem minmax(0, 1fr); }
  fieldset.control { grid-template-columns: 5.5rem auto; justify-content: start; }
  legend { float: left; padding: 0; }
  input[type='range'] { width: 100%; height: 32px; margin: 0; cursor: pointer; }
  .reading { display: grid; grid-template-columns: minmax(0, 1fr) 2.1rem; align-items: center; gap: var(--space-2xs); font-weight: 400; font-variant-numeric: tabular-nums; color: var(--color-muted); }
  .reading input { width: 100%; height: 32px; padding: 0 var(--space-2xs); border: 1px solid var(--color-muted); border-radius: var(--radius-card); background: var(--color-paper); color: var(--color-ink); text-align: right; appearance: textfield; }
  .reading input::-webkit-inner-spin-button { display: none; }
  .reading input:hover { border-color: var(--color-ink); }
  .seg { display: flex; }
  .seg input { position: absolute; opacity: 0; width: 1px; height: 1px; }
  .seg label { display: inline-flex; align-items: center; min-height: 32px; padding: 0 var(--space-sm); border: 1px solid var(--color-muted); margin-left: -1px; background: var(--color-paper); cursor: pointer; }
  .seg label:hover { color: var(--color-ink); background: var(--color-paper-3); }
  .seg label:first-of-type { margin: 0; border-radius: var(--radius-card) 0 0 var(--radius-card); }
  .seg label:last-of-type { border-radius: 0 var(--radius-card) var(--radius-card) 0; }
  .seg input:checked + label { background: var(--color-ink-2); color: var(--color-paper); }
  .seg input:focus-visible + label { outline: 2px solid var(--color-focus); outline-offset: 2px; z-index: var(--z-base); }
  @media (pointer: coarse) { .control { min-height: 48px; } .reading input { font-size: var(--text-md); } .seg label { min-height: 44px; } }
</style>
