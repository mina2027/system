# Repository Guidelines

## Project Structure & Module Organization

This npm workspaces monorepo contains three applications: `apps/backend` (Express API and background jobs), `apps/web` (React/Vite web UI), and `apps/pos-desktop` (Electron POS client). Reusable TypeScript packages live in `packages/`, including `domain`, `validation`, `api-contracts`, and `synchronization`. Backend feature modules are under `apps/backend/src/modules/`. Supporting material lives in `documentation/`, deployment files in `infrastructure/`, utility scripts in `scripts/`, static checks in `tests/`, and fonts in `assets/fonts/`.

## Build, Test, and Development Commands

Run `npm install` at the repository root. Use `npm run dev` to start backend and web together, or `npm run dev:backend`, `npm run dev:web`, and `npm run dev:pos` for an individual app. Build with `npm run build`; app-specific builds are available as `npm run build:backend`, `npm run build:web`, and `npm run build:pos`. Run `npm run typecheck` for workspace TypeScript checks and `npm test` for domain, synchronization, and backend tests. POS tests run separately with `npm run test:pos`. Run repository smoke checks with `node tests/smoke.mjs`; add `--built` after building to check build outputs.

## Coding Style & Naming Conventions

Use TypeScript ES modules and follow the strict shared compiler settings in `tsconfig.base.json`. Match the surrounding code’s formatting and naming: camelCase for functions and variables, PascalCase for React components and types, and descriptive kebab-free filenames such as `SalesPage.tsx` or `sales.test.ts`. Keep shared business rules in `packages/domain` rather than duplicating them across apps. No root formatter or linter script is configured; run `npm run typecheck` before submitting.

## Testing Guidelines

Vitest tests use `*.test.ts` and live in each package or app’s `test/` directory. Add focused tests alongside the module being changed, and use the root `npm test` for the primary suite. Backend tests use an in-memory MongoDB replica set; do not depend on a developer database. The smoke script validates repository structure and deployment assumptions.

## Commit & Pull Request Guidelines

Use short, imperative commit subjects, preferably scoped (for example, `fix(backend): validate allocation expiry`). PRs should summarize behavior changes, link related issues, list validation commands and results, and include screenshots for visible UI changes. Call out configuration or migration changes explicitly.

## Security & Configuration

Use `.env.example` as the configuration template; keep real credentials in local environment files and never commit secrets. Review `documentation/09-security.md` before changing authentication, permissions, or secret handling.
