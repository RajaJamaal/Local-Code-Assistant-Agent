// ESLint flat config for the extension's TypeScript and its webview script.
import eslint from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist/**', 'out/**', 'node_modules/**', '.vscode-test/**'] },
  eslint.configs.recommended,
  tseslint.configs.recommended,
  {
    // The webview script runs in the browser, not in Node.
    files: ['media/**/*.js'],
    languageOptions: {
      sourceType: 'script',
      globals: { ...globals.browser, acquireVsCodeApi: 'readonly' },
    },
  },
);
