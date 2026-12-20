<svelte:options namespace="svg" />

<script lang="ts">
  import type { SVGAttributes } from 'svelte/elements';

  /** One arm from a dot, drawn to (x, y): a wide invisible grip, a line with a light edge, a tip and its name. */
  let { x, y, length, name, on = false, ...rest }: { x: number; y: number; length: number; name: string; on?: boolean } & SVGAttributes<SVGGElement> = $props();
</script>

<g class="part" class:on role="presentation" {...rest}>
  <path class="grip" d="M0 0L{x} {y}" />
  <path class="edge" d="M0 0L{x} {y}" />
  <path class="line" d="M0 0L{x} {y}" />
  <circle class="tip" cx={x} cy={y} r="5" />
  <text x={x + (x / length) * (name.length > 1 ? 12 + name.length * 3.5 : 15)} y={y + (y / length) * 15}>{name}</text>
</g>
