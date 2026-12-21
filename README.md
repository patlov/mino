# Mino

A local-first macOS desktop email client built around **stacks** and **local agents** — inspired by [Linear](https://linear.app) and [Pino](https://karrisaarinen.com/posts/creating-pino-an-email-client-with-stacks/).

No folders, no sidebar clutter, no cloud middleman. Your mail syncs straight into a local SQLite database on your machine, real human conversations stay at the top, and everything automated collapses into stacks below.

![Mino Inbox in Dark Mode](docs/screenshots/inbox-dark.png)

## The idea

Most email clients treat a message from a colleague and a DHL shipping update identically. You end up skimming past receipts, one-time codes, newsletters, and marketing promos just to find the three people actually waiting on you.

Mino splits your inbox into two layers:

- **Personal on top:** Real people you talk to, sorted chronologically with subtle follow-up nudges (`Reply needed`, `Waiting 5d`) so threads don't silently drop.
- **Automated stacks below:** Orders & Receipts, Notifications, Newsletters, Marketing, and Social collapse into clean stacks at the bottom. Open a stack when you want to triage or bulk-archive it; ignore it when you don't.

## Key features

- **Local-first SQLite + FTS5 search:** Every synced message is stored locally in SQLite with full-text prefix indexing (`⌘K` or `/` for instant search, plus on-demand server search for older mail).
- **Multi-provider accounts:** Connect **Gmail** (OAuth2 PKCE), **Microsoft / Outlook / Microsoft 365** (OAuth2 PKCE + Microsoft Graph), or **any IMAP/SMTP server** including **Proton Bridge**.
- **Hybrid classification (deterministic + optional local AI):** Fast local header and EN/DE content rules run offline first. Optionally connect a local [Ollama](https://ollama.com) instance (including Jev decision models like `nimble` over LAN/Tailscale), Anthropic, or OpenAI — with live progress, per-sender SQLite caching, and instant stop/abort.
- **Structured mail intelligence (100% local):** Extracts one-time codes (1-click copy right from the thread row), invoices with amounts and due dates, parcel tracking numbers with carrier links (DHL, Hermes, UPS, DPD, GLS, FedEx, Amazon), and follow-up radar.
- **Ask your inbox & natural-language rules (`⌘J`):** Ask questions across your local archive with clickable thread citations, draft EN/DE replies directly into the inline composer for review, and write plain-language rules (_"Archive marketing emails older than 7 days"_, _"Star any invoice over 100 EUR"_) with a dry-run preview before anything runs.
- **Keyboard-first triage:** `J`/`K` navigate, `E` archive, `S` star, `U` read/unread, `C` compose, `R`/`A`/`F` reply/forward, `Shift+Click` / `⌘+Click` multi-select, right-click context menus, and 10-second undo on bulk actions.
- **In-app macOS updates with SHA-256 verification:** Quiet titlebar pill (`↑ Update`) checks GitHub Releases, verifies the `.dmg` against `SHA256SUMS.txt`, swaps `/Applications/Mino.app`, and relaunches.

|            Ask Your Inbox (`⌘J`)             |           Natural-Language Agent Rules           |
| :------------------------------------------: | :----------------------------------------------: |
| ![Ask Inbox](docs/screenshots/ask-inbox.png) | ![Agent Rules](docs/screenshots/agent-rules.png) |

## Install (macOS Apple Silicon)

1. Download the latest `Mino-*-arm64.dmg` from [GitHub Releases](https://github.com/patlov/mino/releases).
2. Drag `Mino.app` into `/Applications`.
3. Because builds are currently unsigned (no Apple Developer ID cert yet), clear the quarantine flag once on first install:

```bash
xattr -cr /Applications/Mino.app && open /Applications/Mino.app
```

After that, future releases can be installed in one click from the titlebar update pill inside Mino.

## Development

Requirements: Node.js 24+, `pnpm`.

```bash
pnpm install
pnpm dev          # starts Electron with hot reload
pnpm typecheck    # TypeScript checks (main + renderer)
pnpm lint         # Biome lint & format check
pnpm test         # Vitest suite
pnpm build        # production bundle
```

To package a local unsigned macOS `.dmg`:

```bash
CSC_IDENTITY_AUTO_DISCOVERY=false pnpm --filter @mino/desktop package:mac
```

### Optional OAuth & local AI setup

- **Gmail / Microsoft OAuth:** Copy `.env.example` to `.env` and add `GOOGLE_OAUTH_CLIENT_ID` (Desktop app) or `MICROSOFT_CLIENT_ID` (Azure Mobile & desktop public client with redirect URI `http://127.0.0.1`), or enter them directly in the Connect Account modal.
- **Local Ollama on a Mac or Linux homeserver:** Open **Settings (`⌘,`) → AI Classification**, choose **Local / Homeserver**, and point to `http://<host>:11434/v1/systemone` (for `nimble` / `tev1`) or `http://<host>:11434/api/chat` (for `qwen3:4b` / `llama3.2`).

## Security & privacy

- **Zero backend / zero telemetry:** Mino talks only to your mail servers, GitHub Releases (when checking updates), and whichever AI endpoint you explicitly enable.
- **Hardened Electron shell:** `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, strict CSP, DOMPurify HTML sanitization inside a `sandbox="allow-popups"` iframe (`default-src 'none'`), remote tracking images blocked by default, deceptive-link warnings, and executable attachment blocking.
- **Keychain secrets & verified updates:** Passwords, OAuth tokens, and API keys are encrypted via macOS Keychain (`safeStorage`), IMAP/SMTP enforce strict TLS (`rejectUnauthorized: true`), and self-updates verify `SHA256SUMS.txt` before swapping the app bundle.
- **Caveat for corporate use:** Local SQLite (`mino.db`) relies on macOS FileVault for disk encryption rather than app-level SQLCipher, and `.dmg` releases are currently unsigned.
