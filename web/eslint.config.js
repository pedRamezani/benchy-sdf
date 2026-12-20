// Lints the app the way ruff lints the Python: `npm run lint`, and `npm run lint -- --fix` for what it can fix.
// svelte-check (`npm run check`) does the types; this catches mistakes the types allow.
import js from '@eslint/js';
import svelte from 'eslint-plugin-svelte';
import globals from 'globals';
import ts from 'typescript-eslint';
import svelteConfig from './svelte.config.js';

export default ts.config(
  { ignores: ['dist', 'viewer.html', 'test-results', 'playwright-report', 'src/lib/mesher/*.wasm'] },
  js.configs.recommended,
  ...ts.configs.strictTypeChecked,
  ...svelte.configs.recommended,
  {
    languageOptions: {
      globals: { ...globals.browser, ...globals.node },
      parserOptions: {
        projectService: true,
        extraFileExtensions: ['.svelte'],
        parser: ts.parser,
        svelteConfig
      }
    }
  },
  {
    files: ['**/*.svelte', '**/*.svelte.ts'],
    languageOptions: { parserOptions: { parser: ts.parser } }
  },
  {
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
    files: ['*.js', '*.ts', 'scripts/**', 'tests/**'],
    rules: { 'svelte/no-navigation-without-resolve': 'off' }
  }
);
