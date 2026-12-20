# HKDSE ICT (2025–2027 Syllabus) Learning & SQL Studio (`remake/v2`)

A calm, school-deployable, single-process interactive learning platform tailored to the **CDC–HKEAA HKDSE ICT (2025–2027)** curriculum (`C-A`–`C-E` Compulsory Part and `E-2A`–`E-2C` Electives).

Engineered under [`docs/ENGINEERING_PRINCIPLES.md`](docs/ENGINEERING_PRINCIPLES.md).

## Architecture Highlights

- **Single-Process Runtime**: Node.js 24 LTS + TypeScript (`strict: true`) + Express serves both the REST API and compiled React + Vite academic studio.
- **Persistent App Store (`/data/app.db`)**: Built-in `node:sqlite` in `WAL` mode (`PRAGMA foreign_keys = ON`, atomic transactions) storing classes, users, sessions, attempts, self-assessments, and content-sync audit logs.
- **Isolated SQL Sandbox (`SqlSandboxRunner`)**: Runs student SQL inside a Node `worker_threads` worker against an ephemeral WebAssembly SQLite (`sql.js`) `:memory:` database seeded from `schema.sql` + `seed.sql` with `PRAGMA foreign_keys = ON`, hard 1,000 ms timeout (`worker.terminate()`), and row caps — structurally unable to touch `/data/app.db` or host files.
- **Dual-Repository Content Adapter**:
  - `CONTENT_SOURCE=local` (default): Boots offline from `./fixtures/golden-content` with zero tokens or network calls.
  - `CONTENT_SOURCE=github`: Downloads tarballs from a private question-bank repository (`CONTENT_REPO`, `CONTENT_REF`, `CONTENT_GITHUB_TOKEN` with `Contents: Read-only`), validates JSON Schema + syllabus + live SQLite datasets in a staging directory, and atomically swaps into `/data/content/active` (retaining the prior valid cache on any failure).
- **Four Native Practice Studios**:
  - **SQL Lab**: Split-pane schema/sample-row inspector, syntax-highlighted editor (`Ctrl/Cmd + Enter`), live result table, structured diff diagnostics (column mismatch, row-count diff, ordering hints, `CREATE VIEW`/`verify_sql` grading).
  - **MCQ Studio**: Clean A–D options with full explanations and per-option `distractor_notes`.
  - **Trace Table Studio**: Side-by-side pseudocode + interactive dry-run grid with per-row/per-cell divergence highlighting.
  - **Structured Self-Check**: Markdown answer composer + interactive `marking_scheme` checklist + `sample_answer` + `common_pitfalls`.
- **Optional Google Sign-In (OAuth 2.0 / OIDC)**: Enabled by default (`AUTH_GOOGLE_ENABLED=true`) with PKCE + signed `state`/`nonce` protection, degrading gracefully to local auth when `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` are omitted or disabled.
- **Decoupled Ad Slot Architecture**: Tasteful desktop side-rail slots (`>= 1480px`) driven by `ADS_ENABLED` and `AD_PROVIDER` (`placeholder | adsense | sponsor | none`), collapsing automatically on narrow viewports, suppressed cleanly for `is_ad_free` / `supporter` / `school_licensed` users, with built-in `/privacy` and `/ads.txt` support.

## Quick Start (Local Offline Development)

```bash
npm ci
npm run build
npm start
```

Open `http://localhost:3000`. On first launch (when no users exist in `data/app.db`), the browser displays the **First-Run Administrator Setup** screen.

## School Deployment (Docker Compose)

1. Copy `.env.example` to `.env` and set a strong `SESSION_SECRET` (plus `CONTENT_SOURCE=github`, `CONTENT_REPO`, and a `Contents: Read-only` `CONTENT_GITHUB_TOKEN` to connect your private question bank).
2. Launch with one command:

```bash
docker compose up -d
```

3. Verify readiness:

```bash
curl http://localhost:3000/health
```

## Static Edition (Zero-Server GitHub Pages)

In addition to the full-stack Node.js + SQLite server, the platform compiles into a completely serverless **Static Edition** powered by an in-browser Web Worker WASM SQLite 3 sandbox and `localStorage` progress persistence (with JSON export/import):

```bash
# Build static bundle locally from a question-bank directory (defaults to ../DSE-ICT-Question-Bank or ./fixtures/golden-content)
CONTENT_LOCAL_PATH=../DSE-ICT-Question-Bank npm run build:static

# Preview dist/static locally
npm run preview:static
```

GitHub Pages deployment is automated via [`.github/workflows/deploy-pages.yml`](.github/workflows/deploy-pages.yml), which fetches the private `DwwLSM/DSE-ICT-Question-Bank` repository at build time using the encrypted Actions secret `CONTENT_GITHUB_TOKEN` (never exposed in client assets), validates all questions and SQLite datasets, and publishes `dist/static/` with SPA fallback routing (`404.html`), `/privacy`, `robots.txt`, `sitemap.xml`, and optional `/ads.txt` and `CNAME`.

### Custom Domain & Google AdSense Setup (GitHub Pages)
To bind a custom root domain and activate Google AdSense on the static edition without touching code, add repository **Variables** (or `ADS_TXT_CONTENT` as a Secret/Variable) under **Settings → Secrets and variables → Actions**:
- `PAGES_CNAME`: Your custom domain (e.g., `ict.example.com`). Automatically switches `VITE_BASE_PATH` to `/`, emits `CNAME`, and updates `sitemap.xml`/`robots.txt`.
- `VITE_AD_PROVIDER`: Set to `adsense` (defaults to calm `placeholder` side rails).
- `VITE_ADSENSE_CLIENT_ID`: Your publisher ID (`ca-pub-...`). Automatically generates `/ads.txt` if `ADS_TXT_CONTENT` is not explicitly set.
- `VITE_ADSENSE_SLOT_LEFT`, `VITE_ADSENSE_SLOT_RIGHT`: Desktop side-rail slot IDs.
- `ADS_TXT_CONTENT` *(optional)*: Custom multi-line `/ads.txt` content overriding the auto-generated line.

## Testing & Quality Checks

```bash
npm run typecheck
npm run lint
npm test
npm run build
```
