<script lang="ts">
  import { onMount } from 'svelte';
  import type { Model, Op } from '../lib/ops';
  import type { Camera, Renderer, Slice } from '../lib/renderer';

  let { renderer, model, ops, slice, canvas = $bindable() }: { renderer?: Renderer; model: Model; ops: Op[]; slice: Slice; canvas?: HTMLCanvasElement } = $props();

  let cam = $state<Camera>({ az: -0.85, el: 0.4, zoom: 0.78 });
  let frame = 0, settle: ReturnType<typeof setTimeout>, pinch = 0;
  const pointers = new Map<number, [number, number]>();

  // Draft resolution while something moves, full resolution once it rests. The draft gets coarser on
  // hardware that cannot keep up, so that a phone stays responsive with a long list of operations.
  let draft = 0.55, last = 0;
  function pace(now: number) {
    const took = now - last;
    last = now;
    if (took > 250) return; // a pause, or the first frame after one
    if (took > 45) draft = Math.max(0.2, draft * 0.85); else if (took < 24) draft = Math.min(0.55, draft * 1.04);
  }
  function redraw() {
    const draw = (q: number) => { cancelAnimationFrame(frame); frame = requestAnimationFrame((now) => {
      if (q < 1) pace(now);
      renderer?.use(model);
      renderer?.draw(ops, cam, slice, q);
    }); };
    draw(draft);
    clearTimeout(settle);
    settle = setTimeout(() => draw(Math.min(1, draft * 2.5)), 160);
  }
  $effect(() => {
    if (!renderer) return;
    void JSON.stringify([model, ops, cam, slice]);
    redraw();
  });
  onMount(() => {
    const watch = new ResizeObserver(() => renderer && redraw());
    watch.observe(canvas!);
    return () => { watch.disconnect(); cancelAnimationFrame(frame); clearTimeout(settle); };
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
    const act: Record<string, () => void> = {
      ArrowLeft: () => orbit(-0.1, 0), ArrowRight: () => orbit(0.1, 0), ArrowUp: () => orbit(0, 0.1), ArrowDown: () => orbit(0, -0.1),
      '+': () => zoom(0.9), '=': () => zoom(0.9), '-': () => zoom(1.1)
    };
    if (act[e.key] && !e.metaKey && !e.ctrlKey) { e.preventDefault(); act[e.key](); }
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions, a11y_no_interactive_element_to_noninteractive_role -->
<canvas
  bind:this={canvas}
  {@attach wheel}
  tabindex="0"
  role="img"
  aria-label="The boat. Drag or use the arrow keys to turn it, scroll or press plus and minus to zoom."
  onpointerdown={down}
  onpointermove={move}
  onpointerup={up}
  onpointercancel={up}
  onkeydown={key}
></canvas>

<style>
  canvas { position: absolute; inset: 0; width: 100%; height: 100%; touch-action: none; cursor: grab; }
  canvas:active { cursor: grabbing; }
  canvas:focus-visible { outline-offset: -2px; }
</style>
