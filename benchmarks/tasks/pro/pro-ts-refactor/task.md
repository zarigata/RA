# Dedupe validation

`src/forms.ts` duplicates the email and age validation that already lives in `src/validate.ts`. Refactor `forms.ts` to import and use `isValidEmail` and `isValidAge` from `./validate.ts`, removing its local copies (including the email regex literal). Behaviour must not change: `bun test` must stay green. Do not modify the tests or `validate.ts`.
