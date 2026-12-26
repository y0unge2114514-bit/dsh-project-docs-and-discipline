import js from '@eslint/js';
import globals from 'globals';

export default [
  {
    ignores: ['node_modules/**', '.agents/**', '.tmp-*', '**/.eslint-report.json'],
  },
  js.configs.recommended,
  {
    files: ['**/*.{js,mjs}'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: { ...globals.node },
    },
  },
  {
    files: ['lib/client.js'],
    languageOptions: {
      globals: { ...globals.browser, ...globals.node },
    },
  },
];
