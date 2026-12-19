# Architecture & Implementation Decisions

## 2026-12-19 — Plain forward-only SQL migrations over Drizzle ORM

- **Decision:** Use numbered forward-only SQL migrations in `apps/desktop/src/main/db/migrations/` run directly against `better-sqlite3`, instead of introducing Drizzle ORM.
- **Why:** The data model uses SQLite FTS5 external-content virtual tables and sync triggers, which Drizzle does not model natively. Plain SQL keeps the schema exact, zero-overhead, and trivial to audit.
- **Alternatives:** Drizzle ORM with manual SQL escapes for FTS5 and triggers.

## 2026-12-19 — Denormalized `messages.to_text` column for FTS5 external-content table

- **Decision:** Store a plain-text `to_text` column on `messages` alongside `to_json`.
- **Why:** SQLite FTS5 external-content tables (`content='messages', content_rowid='id'`) require every indexed column (`subject, from_name, from_addr, to_text, body_text`) to exist on the content table so updates, deletes, and rebuilds work cleanly.
- **Alternatives:** Contentless FTS5 table (loses `rebuild` and makes updates fragile) or indexing raw JSON in `to_json` (pollutes search with JSON syntax).

## 2026-12-19 — Biome for linting and formatting

- **Decision:** Use `@biomejs/biome` as a single dev dependency for linting and formatting.
- **Why:** One fast binary replaces ESLint, Prettier, and multiple TypeScript/React plugins with minimal config and sub-second CI checks.
- **Alternatives:** ESLint + Prettier + `@typescript-eslint` + `eslint-plugin-react`.

## 2026-12-19 — CommonJS preload bundle (`.cjs`) under `"type": "module"`

- **Decision:** Build `apps/desktop/src/preload/index.ts` to `out/preload/index.cjs` with `externalizeDeps: false`.
- **Why:** Electron requires CommonJS for sandboxed (`sandbox: true`) preload scripts even when the package sets `"type": "module"`. Bundling dependencies inline ensures the sandboxed preload has no external `require` lookups.
- **Alternatives:** Removing `"type": "module"` from `apps/desktop/package.json` or disabling sandbox (rejected for security).

## 2026-12-19 — `better-sqlite3` v13 N-API binary across Node and Electron

- **Decision:** Use `better-sqlite3@13.2.0` without `@electron/rebuild`.
- **Why:** `better-sqlite3` v13 targets Node-API (`node-addon-api`) with prebuilt binaries that load cleanly in both system Node (Vitest) and Electron's embedded Node runtime without ABI rebuilds.
- **Alternatives:** Pinning `better-sqlite3` v11/v12 and running `@electron/rebuild` on every switch between Electron and Vitest.
