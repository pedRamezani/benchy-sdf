<script lang="ts">
  import { tick } from 'svelte';
  import { type Definition, SHAPES, type Source, type Values } from '../lib/ops';
  import { num } from '../lib/ops/util';
  import { highlight, knobs, type Lit, turn } from '../lib/ops/glsl';
  import type { Checked } from '../lib/own';
  import Code from './Code.svelte';
  import Control from './Control.svelte';

  /**
   * The definition of a shape with text of its own, as the program prints it, with that text open for editing: GLSL
   * between the quotes of glsl(), or the equation in implicit().
   * The code changes the shape only when applied and only if it checks out, so a half-typed line never breaks the
   * preview. Applying measures the slope too, and so does a new size. Every source it stands for changes with it.
   */
  let { def, check, remember }: { def: Definition; /** Missing while the GPU starts. */ check?: (source: Source, text: string) => Checked; remember: () => void } = $props();

  const uid = $props.id();
  const source = $derived(def.sources[0]), edit = $derived(SHAPES[source.id].edit!), values = $derived(source.values);
  const value = $derived(edit.shown(values)), slope = $derived(Number(values.slope));
  const around = $derived(edit.around(def.line, value));
  const set = (v: Values) => { for (const s of def.sources) Object.assign(s.values, v); };

  let draft = $state(''), error = $state<string>(), shown = '', leaving = false;
  // Undo, a link or another shape puts new code in: the box follows.
  $effect.pre(() => { if (value !== shown) { draft = shown = value; error = undefined; } });
  // Something it is measured with changed, such as the size of its box: measure again, without a step of its own to undo.
  let measured = '';
  const key = $derived(JSON.stringify({ ...values, slope: 0 }));
  $effect(() => {
    if (!check || key === measured || !edit.measured(values)) return;
    measured = key;
    const got = check(source, value);
    if ('slope' in got && got.slope !== slope) set({ slope: got.slope });
  });

  /** Checks the draft and, if it holds, makes it the shape. A slider remembers its own step before it moves. */
  function apply(remembering = true) {
    if (!check) { error = 'The preview is still starting.'; return; }
    const got = check(source, draft);
    if ('error' in got) { error = got.error; return; }
    error = undefined;
    if (draft === value && got.slope === slope) return;
    if (remembering) remember();
    set({ ...edit.set(values, draft), slope: got.slope });
    measured = key;
    shown = draft = value; // as it is printed now, such as with np. in front of a function
  }

  // Sliders: each one writes its number into the code, so the code stays the whole story.
  const sliders = $derived(edit.line ? [] : knobs(draft));
  let queued = false;
  function slide(i: number, v: number) {
    draft = turn(draft, sliders[i], v);
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; apply(false); }); // a drag measures once a frame, not on every step
  }

  /** The code in lines of coloured pieces, so the line the GPU complains about can be marked. */
  const lines = $derived.by(() => {
    const out: Lit[][] = [[]];
    for (const lit of highlight(draft)) {
      lit.text.split('\n').forEach((text, i) => { if (i) out.push([]); if (text) out.at(-1)!.push({ text, kind: lit.kind }); });
    }
    return out;
  });
  const wrong = $derived(Number(/^line (\d+)/.exec(error ?? '')?.[1] ?? 0));

  // Until it is opened the code reads as the rest of the program, grey and plain. Something pending keeps it open.
  let editing = $state(false), area = $state<HTMLTextAreaElement>(), view = $state<HTMLPreElement>();
  const quiet = $derived(!editing && draft === value && !error);
  /** Opens the code for editing, with the caret where it was clicked, or at the start from the keyboard. */
  async function open(e: MouseEvent & { currentTarget: HTMLButtonElement }) {
    let at = 0;
    if (e.detail && view) {
      e.currentTarget.style.pointerEvents = 'none'; // to find the letter under the button
      const pos = document.caretPositionFromPoint(e.clientX, e.clientY);
      e.currentTarget.style.pointerEvents = '';
      if (pos && view.contains(pos.offsetNode)) {
        const range = document.createRange();
        range.setStart(view, 0);
        range.setEnd(pos.offsetNode, pos.offset);
        at = Math.min(draft.length, range.toString().length);
      }
    }
    editing = true;
    await tick();
    area?.focus({ preventScroll: true }); // it opens where it was clicked, so nothing needs to move
    area?.setSelectionRange(at, at);
  }

  /** Ctrl or Cmd and Enter applies. Tab indents; after Escape it moves on, as everywhere else. */
  function keys(e: KeyboardEvent & { currentTarget: HTMLTextAreaElement }) {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey || edit.line)) { e.preventDefault(); apply(); }
    else if (e.key === 'Tab' && !leaving && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      // As typed, so the browser's own undo keeps it: nothing newer can do that yet.
      // eslint-disable-next-line @typescript-eslint/no-deprecated
      if (!document.execCommand('insertText', false, '  ')) {
        e.currentTarget.setRangeText('  ', e.currentTarget.selectionStart, e.currentTarget.selectionEnd, 'end');
        draft = e.currentTarget.value;
      }
    }
    leaving = e.key === 'Escape';
  }
</script>

<div class="def">
  <Code text={around[0]} />
  <div class="editor" class:quiet>
    <pre bind:this={view} aria-hidden="true">{#each lines as line, i (i)}<span class:wrong={i + 1 === wrong}>{#each line as lit, j (j)}<span class={lit.kind}>{lit.text}</span>{/each}{i < lines.length - 1 ? '\n' : ' '}</span>{/each}</pre>
    {#if quiet}<button type="button" class="open" aria-label="Edit the {edit.what} of {def.name}" onclick={open}></button>
    {:else}<textarea rows="1" bind:this={area} onblur={() => (editing = false)} id="{uid}-code" name="{uid}-code" aria-label="The {edit.what} of {def.name}" spellcheck="false" autocapitalize="off" autocomplete="off" bind:value={draft} onkeydown={keys} aria-describedby="{uid}-note {uid}-keys" aria-invalid={error !== undefined}></textarea>{/if}
  </div>
  <Code text={around[1]} />
  <p id="{uid}-keys" class="visually-hidden">{edit.line ? 'Enter applies it.' : 'Control or Command and Enter applies it. Tab indents; press Escape, then Tab, to move on.'}</p>
  {#if sliders.length}
    <div class="sliders" onpointerdowncapture={remember} onkeydowncapture={(e) => { if (!e.repeat && e.key.length > 1 && e.key !== 'Tab' && e.key !== 'Shift') remember(); }}>
      {#each sliders as k, i (k.name)}
        <Control param={num(k.name, k.label, k.min, k.max, k.step, k.value, '')} value={k.value} id="{uid}-{k.name}" {remember} onchange={(v) => slide(i, Number(v))} />
      {/each}
    </div>
  {/if}
  <div class="row" hidden={draft === value}>
    <!-- After an error the code is usually changed again, so Apply comes back with the change. -->
    {#if draft !== value}<button type="button" class="btn" onclick={() => apply()} aria-keyshortcuts="Control+Enter Meta+Enter">Apply</button>{/if}
    <p id="{uid}-note" class="note" class:error role={error ? 'alert' : undefined}>{error ?? `Not applied yet. ${edit.line ? 'Enter' : 'Ctrl+Enter'} applies it too.`}</p>
  </div>
</div>

<style>
  .def { display: grid; gap: var(--space-2xs); padding: var(--space-2xs) var(--space-md); color: var(--color-muted); --code-value: currentColor; }
  /* The coloured code and the textarea lie on top of each other and grow together, so the program scrolls, not the box.
     One row, as a textarea is two by default and would make a one-line equation taller when opened. */
  .editor { display: grid; margin-block: var(--space-2xs); }
  pre, textarea { grid-area: 1 / 1; margin: 0; padding: var(--space-xs) var(--space-sm); border: 1px solid transparent; border-radius: var(--radius-card); font: var(--text-sm)/1.5 var(--font-code); tab-size: 2; white-space: pre-wrap; overflow-wrap: anywhere; }
  pre { background: var(--color-paper); color: var(--color-ink); }
  textarea { box-sizing: border-box; width: 100%; height: 100%; overflow: hidden; resize: none; border-color: var(--color-muted); background: transparent; color: transparent; caret-color: var(--color-ink); }
  textarea::selection { background: color-mix(in oklch, var(--color-accent) 30%, transparent); color: transparent; }
  textarea:hover { border-color: var(--color-ink); }
  textarea[aria-invalid='true'] { border-color: var(--color-error); }
  .comment { color: var(--color-muted); font-style: italic; }
  .define, .keyword { color: var(--color-accent); }
  .type { color: var(--color-ink-2); font-weight: 600; }
  .call { color: var(--color-ink-2); }
  .number { color: var(--color-code-value); }
  .bad { color: var(--color-error); text-decoration: underline wavy; text-underline-offset: 3px; }
  .wrong { background: color-mix(in oklch, var(--color-error) 18%, transparent); }
  .open { grid-area: 1 / 1; padding: 0; border: 0; border-radius: var(--radius-card); background: none; cursor: text; }
  .quiet pre { background: none; color: var(--color-muted); }
  .quiet pre span { color: inherit; font-weight: inherit; font-style: inherit; }
  .quiet:hover pre { background: var(--color-paper-3); }
  .sliders { display: grid; gap: var(--space-2xs); margin-top: var(--space-xs); font-size: var(--text-sm); color: var(--color-ink-2); }
  .row { display: flex; align-items: center; gap: var(--space-sm); margin-top: var(--space-2xs); font-size: var(--text-sm); }
  .row[hidden] { display: none; }
  .note { margin: 0; color: var(--color-muted); }
  .note.error { color: var(--color-error); }
  @media (pointer: coarse) { pre, textarea { font-size: var(--text-md); } .btn { min-height: 44px; } }
</style>
