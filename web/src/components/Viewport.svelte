<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { cubicOut } from 'svelte/easing';
  import { Tween } from 'svelte/motion';
  import { type Camera, middle } from '../lib/camera';
  import { type Box, type Model, type Op, OPS, type Pipe, plan, type Source, type Vec3 } from '../lib/ops';
  import type { Renderer, Slice } from '../lib/renderer';
  import { track } from '../lib/track';
  import Handles from './handles/Handles.svelte';

  let { renderer, subject, model, pipe, slice, covered, base, unit, selected = $bindable(), turn = $bindable(), remember, onfail, onfull, canvas = $bindable() }: { renderer?: Renderer; /** Changes with the loaded model. */ subject: unknown; model: Model; pipe: Pipe; slice: Slice; covered: number; base: Box; unit: number; /** What is open for editing. */ selected?: Op | Source; /** Rings to turn the open shape instead of arms to move it. */ turn: boolean; remember: () => void; onfail: (e: unknown) => void; onfull: () => void; canvas?: HTMLCanvasElement } = $props();

  let cam = $state<Camera>({ az: -0.85, el: 0.4, zoom: 0.78 });
  let width = $state(0), height = $state(0);
  // The middle of the picture stays put while a line is open or a shape is dragged, or it would run along with
  // every change. When another line opens or the line closes, it catches up with what the steps keep.
  const center = $derived(middle(plan(base, pipe).box));
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const aim = new Tween<Vec3 | undefined>(undefined, { duration: still ? 0 : 320, easing: cubicOut });
  function hold() { void aim.set(aim.current ?? center, { duration: 0 }); }
  async function catchUp() {
    hold();
    const to = center;
    await aim.set(to);
    if (!selected && aim.target === to) void aim.set(undefined, { duration: 0 });
  }
  /** After a drag: catches up only if no line is open, since an open line keeps the picture still. */
  async function release() { if (!selected) await catchUp(); }
  $effect(() => { track(selected); untrack(() => void catchUp()); });
  let settle: ReturnType<typeof setTimeout>, pinch = 0;
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- only the pointer handlers read it, nothing is drawn from it
  const pointers = new Map<number, [number, number]>();

  // A coarse draft while something moves, the best affordable picture once it rests. Both follow from how
  // long the GPU really took per pixel, so a phone stays responsive with a long list of operations.
  let cost = 300, wanted: 'draft' | 'final' | undefined, running = false;
  const within = (ms: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.sqrt(ms / cost)));
  // Jagged edges are smoothed once the view rests, one picture at a time, so that a touch never waits for more than one.
  const PASSES = 8;
  // An open line that throws part of the shape away shows that part see-through. It fades in and out, and the
  // last one stays drawn until it has faded.
  const ghost = $derived(selected && 'on' in selected && selected.on && OPS[selected.id].removes ? selected : undefined);
  const fade = new Tween(0, { duration: still ? 0 : 240, easing: cubicOut });
  let ghostly = $state<Op>();
  $effect(() => {
    const g = ghost;
    untrack(() => {
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- ghost may have come back while it faded
      if (g) { ghostly = g; void fade.set(1); } else void fade.set(0).then(() => { if (!ghost) ghostly = undefined; });
    });
  });
  // `wanted` and `renderer` change while it waits for the next frame, which the type checker cannot see.
  /* eslint-disable @typescript-eslint/no-unnecessary-condition */
  async function run() {
    if (running) return;
    running = true;
    try {
      while (wanted && renderer) {
        const drafting = wanted === 'draft', q = drafting ? within(14, 0.18, 0.75) : within(300, 0.35, 1);
        wanted = undefined;
        await new Promise(requestAnimationFrame);
        renderer.use(model);
        const extra = renderer.draw(pipe, cam, slice, q, covered, aim.current, 0, drafting, ghostly, fade.current), ms = await renderer.finished();
        const final = !wanted && !drafting;
        if (!extra) cost = cost / 2 + Math.max(1, ms - 2) / (q * q) / 2;
        for (let pass = 1; final && pass < PASSES && !wanted && renderer; pass++) {
          await new Promise(requestAnimationFrame);
          if (wanted || !renderer) break;
          renderer.draw(pipe, cam, slice, q, covered, aim.current, pass, false, ghostly, fade.current);
          await renderer.finished();
        }
      }
    } catch (e) { onfail(e); }
    running = false;
  }
  /* eslint-enable @typescript-eslint/no-unnecessary-condition */
  function redraw() {
    wanted = 'draft';
    void run();
    clearTimeout(settle);
    settle = setTimeout(() => { wanted = 'final'; void run(); }, 160);
  }
  $effect(() => {
    if (!renderer) return;
    track(subject, JSON.stringify([model, pipe, cam, slice, covered, aim.current]), ghostly, fade.current);
    redraw();
  });
  onMount(() => {
    const watch = new ResizeObserver(() => renderer && redraw());
    watch.observe(canvas!);
    return () => { watch.disconnect(); wanted = undefined; clearTimeout(settle); };
  });

  const zoom = (k: number) => (cam.zoom = Math.min(4, Math.max(0.2, cam.zoom * k)));
  const orbit = (dx: number, dy: number) => { cam.az -= dx; cam.el = Math.max(-1.55, Math.min(1.55, cam.el + dy)); };

  function down(e: PointerEvent) { canvas!.setPointerCapture(e.pointerId); pointers.set(e.pointerId, [e.clientX, e.clientY]); pinch = 0; }
  function up(e: PointerEvent) { pointers.delete(e.pointerId); pinch = 0; }
  function move(e: PointerEvent) {
    const from = pointers.get(e.pointerId);
    if (!from) return;
    if (pointers.size === 1) orbit((e.clientX - from[0]) * 0.008, (e.clientY - from[1]) * 0.008);
    pointers.set(e.pointerId, [e.clientX, e.clientY]);
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if (pinch) zoom(pinch / d);
      pinch = d;
    }
  }
  function wheel(node: HTMLCanvasElement) {
    const on = (e: WheelEvent) => { e.preventDefault(); zoom(Math.exp(e.deltaY * 0.0015)); };
    node.addEventListener('wheel', on, { passive: false });
    return () => node.removeEventListener('wheel', on);
  }
  function key(e: KeyboardEvent) {
    const act: Partial<Record<string, () => void>> = {
      ArrowLeft: () => orbit(-0.1, 0), ArrowRight: () => orbit(0.1, 0), ArrowUp: () => orbit(0, 0.1), ArrowDown: () => orbit(0, -0.1),
      '+': () => zoom(0.9), '=': () => zoom(0.9), '-': () => zoom(1.1)
    };
    const go = act[e.key];
    if (go && !e.metaKey && !e.ctrlKey) { e.preventDefault(); go(); }
  }
</script>

<!-- svelte-ignore a11y_no_interactive_element_to_noninteractive_role -->
<div class="frame" bind:clientWidth={width} bind:clientHeight={height}>
<canvas
  bind:this={canvas}
  {@attach wheel}
  tabindex="0"
  role="img"
  aria-label="The model. Drag or use the arrow keys to turn it, scroll or press plus and minus to zoom."
  onpointerdown={down}
  onpointermove={move}
  onpointerup={up}
  onpointercancel={up}
  onkeydown={key}
></canvas>
{#if renderer}
  <Handles {base} {pipe} {unit} {cam} frame={{ width, height, covered }} aim={aim.current ?? center} bind:selected bind:turn {remember} {hold} {release} {onfull} />
{/if}
</div>

<style>
  .frame { position: absolute; inset: 0; }
  canvas { position: absolute; inset: 0; width: 100%; height: 100%; touch-action: none; cursor: grab; }
  canvas:active { cursor: grabbing; }
  canvas:focus-visible { outline-offset: -2px; }
</style>
