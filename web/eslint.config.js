// Lints the app the way ruff lints the Python: `npm run lint`, and `npm run lint -- --fix` for what it can fix.
// svelte-check (`npm run check`) does the types; this catches mistakes the types allow.
import js from '@eslint/js';
import svelte from 'eslint-plugin-svelte';
import globals from 'globals';
import ts from 'typescript-eslint';
import svelteConfig from './svelte.config.js';

export default ts.config(
  { ignores: ['dist', 'viewer.html', 'test-results', 'playwright-report'] },
  js.configs.recommended,
  ...ts.configs.strictTypeChecked,
  ...svelte.configs.recommended,
  {
    languageOptions: {
      globals: globals.browser,
      parserOptions: { projectService: true, extraFileExtensions: ['.svelte'], parser: ts.parser, svelteConfig }
    },
    rules: {
      // Numbers go into template strings all the time: shader source, Python, CSS.
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
      // `!` says what the code knows is there: optional methods of a known operation, elements the page always has.
      '@typescript-eslint/no-non-null-assertion': 'off',
      // Event handlers are written as `() => doSomething()`, whatever that returns.
      '@typescript-eslint/no-confusing-void-expression': 'off',
      // `_` marks an argument a callback must take but does not use.
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }]
    }
  },
  {
    files: ['**/*.svelte', '**/*.svelte.ts'],
    languageOptions: { parserOptions: { parser: ts.parser } }
  },
  {
    // In markup the parser loses the types of generic components and of `<script module>` exports, so correct code
    // reads as `any`. svelte-check checks those types.
    files: ['**/*.svelte'],
    rules: Object.fromEntries(['assignment', 'argument', 'call', 'member-access', 'return'].map((r) => [`@typescript-eslint/no-unsafe-${r}`, 'off']))
  },
  {
    // Tests and tools run in Node too.
    files: ['tests/**', '*.ts'],
    languageOptions: { globals: { ...globals.browser, ...globals.node } }
  },
  {
    // Config files and scripts, outside the app's tsconfig.
    files: ['*.js', 'scripts/**'],
    ...ts.configs.disableTypeChecked,
    languageOptions: { ...ts.configs.disableTypeChecked.languageOptions, globals: globals.node }
  }
);
