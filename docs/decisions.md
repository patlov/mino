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

## 2026-12-19 — Sandboxed reader iframe with `sandbox="allow-popups"` and main-process link interception

- **Decision:** Render DOMPurify-sanitized email HTML in `<iframe sandbox="allow-popups">` (no `allow-scripts`, no `allow-same-origin`) with a strict inline CSP (`default-src 'none'; style-src 'unsafe-inline'; img-src data: cid:`), routing link clicks through Electron's `setWindowOpenHandler` and link hover through `update-target-url`.
- **Why:** Keeps email HTML scriptless and opaque-origin while still allowing clicked links to pass through `openExternalSafely` (opening `https:` in the default browser and confirming non-`https:`) and showing real hover targets natively.
- **Alternatives:** Completely empty `sandbox=""` (breaks clicking links in HTML mail) or `allow-scripts` with a postMessage bridge (increases attack surface).

## 2026-12-19 — In-process RFC-compliant TCP IMAP4rev1 mock server for CI integration tests

- **Decision:** Test `ImapProvider` against a real `node:net` IMAP4rev1 + `IDLE` + `UIDPLUS` server in Vitest instead of requiring Docker GreenMail/Dovecot in every CI run.
- **Why:** Exercises real `imapflow` TCP wire traffic (batched metadata fetch, incremental sync, `UIDVALIDITY` change resync, `IDLE` push, socket drop reconnect, MIME parsing) deterministically in under 3 seconds in orbs and GitHub Actions without container startup overhead.
- **Alternatives:** Docker GreenMail or Dovecot sidecar (slower startup and unavailable inside containerless sandboxes).

## 2026-12-19 — Direct Gmail REST API v1 via built-in `fetch` instead of `googleapis`

- **Decision:** Call Gmail REST API v1 and Google OAuth 2.0 endpoints directly with Node's built-in `fetch` instead of installing the `googleapis` monorepo package.
- **Why:** `googleapis` pulls in ~180 MB of unrelated Google APIs; direct typed `fetch` uses zero extra dependencies, bundles cleanly, and tests deterministically against local HTTP fixtures.
- **Alternatives:** Installing `googleapis` or `@googleapis/gmail`.

## 2026-12-19 — Index `snippet` alongside `body_text` in `messages_fts` (migration v3)

- **Decision:** Rebuild `messages_fts` to index `(subject, from_name, from_addr, to_text, snippet, body_text)` via forward-only migration `0003_fts_include_snippet`.
- **Why:** Messages synced in metadata-only mode (before lazy body download) have `body_text = NULL` while `snippet` holds the preview text. Indexing `snippet` makes every synced message immediately searchable via FTS5 without downloading every body upfront.
- **Alternatives:** Eagerly downloading all 90 days of full message bodies on initial sync (too slow and bandwidth-heavy).

## 2026-12-19 — Optional LLM classifier fallback via direct `fetch` and `safeStorage`

- **Decision:** Keep the optional LLM classifier fallback off by default, call Anthropic/OpenAI/Ollama endpoints via native `fetch` without vendor SDKs, store any API key only in `safeStorage`, and gate invocations strictly to threads where the deterministic classifier returned `weakSingleSoftSignal === true`.
- **Why:** Zero added bundle weight, no data sent to any third party unless explicitly enabled by the user, minimal 500-char payload (never attachments), and sender-level SQLite caching (`llm_sender_cache`) prevents redundant API calls.
- **Alternatives:** Bundling `@anthropic-ai/sdk` and `openai` SDKs (unnecessary weight for one JSON-returning prompt).
