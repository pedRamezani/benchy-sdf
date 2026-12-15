<script lang="ts">
  import { tokens } from '../lib/code';
  let { text }: { text: string } = $props();
</script>

<!-- A parent can turn the colours off by setting --code-value and --code-mark to currentColor. -->
<code>{#each tokens(text) as token, i (i)}<span class={token.kind}>{token.text}</span>{/each}</code>

<style>
  code { font-family: var(--font-code); font-size: var(--text-sm); }
  .value { color: var(--code-value, var(--color-code-value)); }
  .mark { color: var(--code-mark, var(--color-muted)); }
  .note { color: var(--color-muted); }
</style>
