<script lang="ts">
  const PATHS = {
    up: 'M4 10l4-4 4 4', down: 'M4 6l4 4 4-4', remove: 'M4.5 4.5l7 7m0-7l-7 7', add: 'M8 3.5v9M3.5 8h9', check: 'M3.5 8.5l3 3 6-7',
    on: 'M2 8s2.2-4 6-4 6 4 6 4-2.2 4-6 4-6-4-6-4zM8 6.5a1.5 1.5 0 100 3 1.5 1.5 0 000-3z',
    undo: 'M6 3.5L3 6.5l3 3M3.500 6.500H9a3.500 3.500 0 010 7H6', redo: 'M10 3.500l3 3-3 3M12.500 6.500H7a3.500 3.500 0 000 7h3',
    off: 'M3 3l10 10M6.5 4.2A6 6 0 018 4c3.800 0 6 4 6 4a10 10 0 01-1.800 2.200M4 5.500A10 10 0 002 8s2.200 4 6 4a6 6 0 002.300-.45'
  };
  let { name }: { name: keyof typeof PATHS } = $props();
</script>

<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d={PATHS[name]} />
</svg>
