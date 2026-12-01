# AGENTS.md

This file provides guidance for coding agents working in this repository.

## Project Overview

灵犀伴学 (AI Growth Companion) — an AI-driven educational companion app for children aged 3-6. It provides personalized learning paths, interactive content, AI chat, and parent controls. The project name is "lingxi" (灵犀).

**Language:** The app UI and learning content are in Chinese. Code identifiers are in English; preserve the surrounding file's established comment language.

## Mandatory Engineering Rules

- **Architecture before implementation:** MUST analyze every requirement and problem at the architecture level before editing code. Identify the affected modules, ownership boundaries, dependencies, data/control flow, and the invariant that should hold; do not start from a preferred patch location.
- **Root cause over symptoms:** MUST trace the failure to its root cause and fix the mechanism that produces it. Fixing only the visible symptom, error message, or one reported example is not acceptable.
- **No scenario-specific hardcoding:** MUST NOT hardcode example text, user IDs, course names, platform-specific branches, or one-off fallbacks to satisfy a particular request. Behavior MUST be driven by explicit intent, contracts, configuration, or general domain rules.
- **Systemic coverage:** MUST inspect callers, parallel implementations, and equivalent paths after locating a defect. Fix shared or repeated behavior through one coherent mechanism, and ensure the solution works for the whole class of inputs rather than only the reported case.
- **Evidence-driven diagnosis:** MUST reproduce or verify the problem and use tests, logs, artifacts, or call-chain evidence to validate the diagnosis. MUST NOT assume the failing layer or apply speculative changes.
- **Proportionate design and verification:** MUST preserve existing architectural boundaries, avoid unrelated refactoring and premature abstractions, and add regression tests for the general behavior and relevant edge cases. Cross-layer changes MUST be planned before implementation and verified beyond the original reproduction.

## Development Commands

### Backend (NestJS)
```bash
cd src/backend
npm install
cp .env.example .env          # PORT=3001, DB_PATH=lingxi.db, JWT_SECRET
npm run start:dev              # Dev server with hot reload on :3001
npm run build                  # Production build
npm run test                   # Jest unit tests
npm run test:cov               # Coverage report
npm run test -- --testPathPattern=auth  # Run single test file
npm run lint                   # ESLint + Prettier
```

### Frontend Web (React/Vite)
```bash
cd src/frontend-web
npm install
npm run dev                    # Vite dev server on :3000
npm run build                  # TypeScript check + Vite production build
npm run lint                   # ESLint
npm run typecheck              # tsc --noEmit
```

### Flutter Frontend (mobile/Web)
```bash
cd src/frontend
flutter pub get
flutter run                    # Requires Flutter SDK + emulator/device
flutter build web              # Web build → build/web/
bash post-build-web.sh         # Required after a deployable Web build
```

### Video Renderer (Remotion)
```bash
cd src/video-remotion
npm install
npm run typecheck
npm run studio                 # Remotion Studio
npm run build                  # Render the configured sample composition
```

### Quick Start (Windows)
`start.bat` installs dependencies, starts the backend on `:3001`, React Web on `:5173`, and Flutter Web on `:8080`, then opens the React app. It preserves the existing database by default; `start.bat --reset-db` explicitly deletes `src/backend/lingxi.db` after the user requests a reset.

**Local test account:** `13800000001` / `password123`. The seeder creates this account only for an empty non-production database; never use or seed it in production.

## Architecture

Three independently run applications live under `src/`—NestJS backend, Flutter client, and React Web client—plus a standalone Remotion renderer under `src/video-remotion/`. There is no workspace-level build orchestrator; each application has its own manifest and commands.

### Backend — `src/backend/` (NestJS + TypeORM)

- **Database:** When `DATABASE_URL` is set, the main connection uses PostgreSQL. Local/test connections use SQLite at `DB_PATH` (default `lingxi.db`), preferring `better-sqlite3` and falling back to file-backed `sql.js`. Production defaults to migration-owned schemas (`synchronize=false`); do not enable schema synchronization against production data.
- **Entities:** Core entities live in `src/database/entities/`; feature-owned entities live beside modules such as `book-skill`, `care`, `memory`, and `safety`. The poetry connection registers `poem`, `author`, and `dynasty` against a separate read-only `poetry.db`; poem annotations persist in the main database.
- **Modules:** `src/app.module.ts` is the authoritative registration list. In addition to auth, users, contents, learning, abilities, achievements, AI, parent, recommend, report, game, voice, notification, SSE, assignment, emergency, reward, video-download, poetry, public-api, and bento, the backend includes health, safety, memory, care, app-update, music, book-skill, and web-search modules.
- **AI and agents:** The legacy `modules/ai/agent/` executor and the newer `src/agent-framework/` coexist. The framework provides multi-agent orchestration, age-aware prompts, conversation persistence, tools, and the pi-ai LLM client with provider fallback and token-usage reporting; the OpenAI SDK remains a fallback when pi-ai cannot load. Business tools live under `modules/ai/agent/tools/` and framework tools under `agent-framework/tools/impl/`; tool parameters use OpenAI-style JSON Schema and TypeScript contracts rather than Zod.
- **Learning and video:** The learning module owns structured lessons, course generation, task queues, and video delivery. The standalone Remotion project supplies deterministic scenes. The default local render chain is `dynamic-remotion` → `remotion`; `agent-remotion` is opt-in via `VIDEO_AGENT_REMOTION=on`, and other engines such as HyperFrames require explicit selection. Queue artifacts are stored under `storage/lesson-videos/`.
- **Configuration:** `ConfigModule` loads `.env` from `AppModule`; runtime/bootstrap configuration is in `src/app.module.ts` and `src/main.ts`. There is no `src/config/` directory.
- **API docs:** Swagger is available at `/api/docs` when enabled; keep `SWAGGER_ENABLED` false or unset in production.

### Flutter Frontend — `src/frontend/`

- **State management:** Provider with `ChangeNotifier` providers under `lib/providers/`, wired in `lib/bootstrap.dart`. Riverpod is declared in `pubspec.yaml` but is not used by the current app code.
- **Services:** `api_service.dart` (Dio HTTP client), `tts_service.dart` (Edge TTS via backend), `storage_service.dart` (SharedPreferences), and `ai_service.dart`.
- **Screens:** `lib/screens/` covers authentication, child/parent homes, learning and structured lessons, games, AI chat, poetry, rewards, achievements, profile, video generation/download, and course-pack management.
- **Components:** Shared UI under `lib/components/` includes `EmptyState`, `ShimmerLoading`, `SpeechInputWidget`, `NotificationPanel`, `AppCard`, and `SectionHeader`.
- **Theme:** `lib/theme/` contains `AppTheme`, child theme variants, route-transition factories in `page_transitions.dart`, and reusable micro-animation helpers in `animation_utils.dart`.
- **Flutter Web build:** Output stays at `src/frontend/build/web/`. After `flutter build web`, run `bash post-build-web.sh`; it enables local CanvasKit, versions `main.dart.js`, adds loader error handling, syncs `web/index.html`, pre-compresses gzip assets, and updates bootstrap references. Keep the CanvasKit renderer—do not rewrite it to the removed HTML renderer.

### Frontend Web — `src/frontend-web/` (React 19 + Vite 6 + Tailwind CSS v4)

- **Routing:** `react-router-dom` `BrowserRouter`/`Routes` in `src/App.tsx`, with `/login`, `/register`, `/mode`, `/student/*`, and `/parent/*` routes plus authentication guards.
- **Auth:** `AuthContext` provides JWT token management. The token is stored in localStorage.
- **API layer:** `src/services/api.ts` contains the `ApiService` client. The base URL is `VITE_API_BASE_URL` when set, otherwise relative `/api`; Vite proxies `/api` to `127.0.0.1:3001` in development.
- **Styling:** Tailwind CSS v4 with the project theme and Motion (`motion/react`) for animations.
- **Key views:** `StudentDashboard`, `ParentDashboard`, `ContentDetail`/`StructuredLessonView`, `AIChat`/`AIChatPage`, achievements, profile/settings, and music.

### Learning Content — `src/content/`

JSON curriculum files are organized by age group: `3-4-years/` currently contains 18 courses and `5-6-years/` contains 28 (46 total as of 2026-11-29). Topics span language, math, science, art, and social-emotional learning. On startup, the seeder validates and syncs these files into structured lessons instead of inserting them only once.

## Key Patterns

- **Age groups** are `3-4` and `5-6` throughout the system — content, AI responses, and recommendations adapt to these groups.
- **JWT auth** with 7-day expiry, bcrypt hashing. All protected endpoints use `@UseGuards(JwtAuthGuard)`.
- **Database resets:** Normal startup preserves data. `start.bat --reset-db` is the explicit local reset path and deletes only `src/backend/lingxi.db`; stop the backend and back up the database before using it. Restarting runs migrations when required and synchronizes course content.
- **API prefix:** All backend routes are under `/api/`.
- **Video generation:** Uses the standalone Remotion project and a backend task queue. Default rendering is `dynamic-remotion` → `remotion`, with experimental engines behind explicit configuration. Generated lesson videos are stored under `storage/lesson-videos/` and served through the learning video APIs.
- **Flutter Web deploy:** Build output stays at `src/frontend/build/web/`; deploy the directory with the chosen static host or nginx configuration. Do not copy it into `backend/public/`. After rebuilding, run `bash post-build-web.sh` to apply local CanvasKit, cache busting, loader error handling, gzip assets, and bootstrap/index updates.
- **Agent tools:** Legacy business tools are in `src/backend/src/modules/ai/agent/tools/`; framework tools are in `src/backend/src/agent-framework/tools/impl/`. Keep tool metadata, validators, and capability checks aligned with the shared TypeScript contracts and JSON Schema.

## Task Closure

- After changing files, check `git status` and review the diff for unrelated or sensitive changes.
- Create a commit only when the user explicitly requests one, using a concise conventional message. Do not commit read-only audits, review-only work, or changes the user wants to keep local.

## Deployment

The repository supports multiple deployment shapes. Treat `DEPLOYMENT-CHECKLIST.md` and `deploy.sh` as host-deployment references, not proof of the currently active production topology; remote nginx, systemd, DNS, and tunnel state must be verified before changing services.

- **Docker Compose:** `docker-compose.yml` builds the backend and React Web locally; `docker-compose.prod.yml` uses published images. These expose the backend on `:3000` and the frontend on `:80`.
- **Railway:** `railway.json` builds and starts only the NestJS backend and uses `/api/contents` as its health check.
- **Host deployment:** `deploy.sh` and the checklist document Node.js 22, a backend on `:3001`, user systemd services, nginx, and Cloudflare Tunnel. The script pins Node `v22.22.0`; the backend Dockerfile uses Node 22. Native `better-sqlite3` must always match the exact Node binary used by the service.
- **Documented host URLs:** Flutter Web `https://lingxi.chataifree.eu.org/`; React Web `https://lingxi-web.chataifree.eu.org/`. Both are intended to proxy `/api/` and `/uploads/` to the backend. Verify DNS and live responses before relying on them.
- **Build outputs:** React Web builds to `src/frontend-web/dist/`; Flutter Web builds to `src/frontend/build/web/` and then requires `post-build-web.sh`; NestJS builds to `src/backend/dist/`.
- **Host deploy commands:** `cd src/frontend && flutter build web && bash post-build-web.sh`; `cd src/frontend-web && npm run build`; `cd src/backend && npm run build`. Restart `lingxi-backend.service` only after confirming its unit file, environment, database, and runtime Node version.
- **SQLite fallback:** `sql.js` persists through `location: DB_PATH` plus `autoSave: true`. If native bindings fail, rebuild `better-sqlite3` with the same Node/npm toolchain as the service (for the documented host setup, activate Node 22 first, then run `npm rebuild better-sqlite3` in `src/backend`).
- **nginx uploads:** Use `location ^~ /uploads/` so extension regex locations do not intercept uploaded images. The repository's host documents disagree on the Flutter nginx port (`80` versus `8080`); read the active remote configuration instead of assuming either value.
- **Cloudflare Tunnel:** The host checklist records an HTTP2/QUIC workaround and a cloudflared version pin. These are environment-specific operational notes; revalidate them before applying the same constraint elsewhere.
- **Health checks:** Prefer the active site's `/api/contents` for an API check. The documented external smoke check is `curl -s -o /dev/null -w "%{http_code}" https://lingxi.chataifree.eu.org/` (expect 200); if unavailable, check the local nginx/backend endpoints and service logs.
