import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';

const noNumberForMoney = {
  'no-restricted-globals': [
    'error',
    { name: 'parseFloat', message: 'Money is decimal.js (CLAUDE.md rule 2).' },
    { name: 'Number', message: 'Money is decimal.js (CLAUDE.md rule 2). Use dec()/parseUserAmount().' },
  ],
  'no-restricted-properties': [
    'error',
    { object: 'Number', property: 'parseFloat', message: 'Money is decimal.js (CLAUDE.md rule 2).' },
  ],
};

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      'no-restricted-syntax': [
        'error',
        {
          // Only src/ledger may write the ledger tables (CLAUDE.md rule 4).
          selector: "TemplateElement[value.raw=/insert\\s+into\\s+wm_(postings|transactions)|update\\s+wm_(postings|transactions)|delete\\s+from\\s+wm_(postings|transactions)/i]",
          message: 'Writes to wm_transactions / wm_postings belong in src/ledger.',
        },
      ],
    },
  },
  {
    files: ['src/ledger/**/*.ts', 'src/lib/format.ts'],
    rules: noNumberForMoney,
  },
  {
    files: ['src/ledger/**/*.ts', 'tests/**/*.ts', 'src/db/seed.ts'],
    rules: { 'no-restricted-syntax': 'off' },
  },
  globalIgnores(['.next/**', 'out/**', 'build/**', 'next-env.d.ts', 'drizzle/meta/**', 'fonts/**', 'docs/**']),
]);
