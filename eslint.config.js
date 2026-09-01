import tseslint from 'typescript-eslint';

// One rule, applied to .js and .ts alike.
//
// Kept in a shared const because the two blocks below MUST stay identical: a
// file that moves from .js to .ts during the TypeScript conversion has to keep
// the same ban, and the failure mode when it doesn't is invisible. eslint lints
// no .ts file at all without a parser — it reports "File ignored because no
// matching configuration was supplied" and exits 0 — so before this block
// existed, `git mv repo-scan.js repo-scan.ts` silently dropped that file's
// banned try-catch off the report while leaving the code untouched.
const banTryCatch = {
  'no-restricted-syntax': ['error', {
    selector: 'TryStatement',
    message: 'try-catch is banned. Errors must propagate to the top-level handler (handlePost, the AI stream ai-error event, or the global unhandledrejection listener in public/error-banner.ts). If you absolutely need try-catch, add an eslint-disable comment explaining why.',
  }],
};

export default [
  {
    // Code we did not write and cannot fix. Linting it produces findings nobody
    // can act on, and a rule that reports 17 unfixable errors is a rule everyone
    // learns to scroll past — which is how the real try-catch violations
    // survived until this config got an invocation path.
    ignores: [
      'public/vendor/**',
      'compare-results/**',
      'audit-results/**',
      'troubleshoot-results/**',
      'coverage/**',
      '.nyc_output/**',
      'visreg_data/**',
      'data/**',
    ],
  },
  {
    rules: banTryCatch,
  },
  {
    // Parser only — deliberately NOT typescript-eslint's recommended rule sets.
    // The point here is to keep the EXISTING ban working across the conversion,
    // not to open a new rule surface mid-flight. Turning those on is a separate,
    // deliberate decision.
    files: ['**/*.ts'],
    languageOptions: { parser: tseslint.parser },
    rules: banTryCatch,
  },
];
