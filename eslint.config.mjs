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
    files: ['src/**/*.{js,jsx}'],
    languageOptions: {
      parserOptions: { ecmaFeatures: { jsx: true } },
      globals: { history: 'readonly' },
    },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'no-shadow': ['error', { builtinGlobals: true }],
      'react-hooks/exhaustive-deps': 'warn',
    },
  },
];
