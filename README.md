# DillyIntel

Clean-slate rebuild of Dilly Intel.

## Status

Greenfield. The scaffold is in place; the application is being designed from zero.

## Lineage

This repo deliberately shares no code with its predecessors. For historical reference only:

- **`parksisdumb/dilly-intel`** — Dilly Intel v1. Archived 2026-07-06. Next.js app plus a set of
  Python county-record scrapers and shapefile ingest. Useful as a source of domain knowledge
  (parcel data shapes, scraper edge cases), not as a source of code.
- **`parksisdumb/DILLYV2`** — the live Dilly product. Contains an "intel seam" that this project
  is expected to eventually supersede or absorb. Any integration contract between the two should
  be written down here before it is built.

## Stack

Mirrors the live product so engineers move between repos without re-learning the tooling.

| | |
|---|---|
| Framework | Next.js 16 (App Router) |
| Language | TypeScript 5 |
| UI | React 19, Tailwind CSS 4 |
| Lint | ESLint 9 (`eslint-config-next`) |

Not yet added, but expected based on the live product — pull these in when the design calls for
them rather than up front: `@supabase/ssr` + `@supabase/supabase-js` (data/auth), `inngest`
(background jobs), `@anthropic-ai/sdk` (model calls).

## Getting started

```bash
npm install
npm run dev
```

Open http://localhost:3000.

## Scripts

| Command | Does |
|---|---|
| `npm run dev` | Dev server |
| `npm run build` | Production build |
| `npm start` | Serve the production build |
| `npm run lint` | ESLint |

## Environment

No environment variables are required yet. When the first one is introduced, add it to a committed
`.env.local.example` with a dummy value, and keep real values in `.env.local` — `.gitignore`
excludes every `.env*` file except the example.

## Note on visibility

This repository is public. Nothing secret should ever land in it, including in commit history.
