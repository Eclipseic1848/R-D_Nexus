import tsParser from '@typescript-eslint/parser';
import reactHooks from 'eslint-plugin-react-hooks';

export default [
  {
    files: ['{src,server,shared,scripts,tests,worker}/**/*.{js,jsx,mjs}'],
    rules: {
      'no-shadow': 'warn',
      'no-unused-vars': 'warn',
    },
  },
  {
    files: ['{src,server,shared,scripts,tests,worker}/**/*.{ts,tsx}'],
    languageOptions: { parser: tsParser },
    rules: {
      'no-debugger': 'error',
      'no-unreachable': 'error',
      'no-unsafe-finally': 'error',
      'no-fallthrough': 'error',
    },
  },
  {
    files: ['src/**/*.{js,jsx}'],
    rules: { 'no-shadow': ['error', { builtinGlobals: true }] },
  },
  {
    files: ['src/**/*.{js,jsx,ts,tsx}'],
    languageOptions: {
      parserOptions: { ecmaFeatures: { jsx: true } },
      globals: { history: 'readonly' },
    },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/exhaustive-deps': 'warn',
    },
  },
];
