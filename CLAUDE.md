@AGENTS.md

## Commands
- `npm test` unit tests (node:test + tsx), `npm run lint`, `npx tsc --noEmit`
- `npm run test:e2e` pytest e2e (needs simulator), `npm run server:test` backend

## Layout
- `src/` app code (expo-router in `src/app`), `server/` backend, `e2e/` UI tests, `specs/` and `docs/` product notes

## Rules
- Production App Store app: don't break offline mode, VoiceOver labels, or iPad/Mac layouts.
- Run the `code-reviewer` agent after non-trivial changes.
- Ask before editing files; commit/push only on request.
