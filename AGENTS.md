# althingi-search

Search over the speeches of the Icelandic parliament: Bun, Hono and Postgres, live at althingi.solberg.is.

- Owner decisions: `docs/DECISIONS.md`. Read it before changing search, ingest or anything a visitor sees.
- Operations, and rules that must not be broken: `docs/RUNBOOK.md`.
- The public site for AI clients (MCP, Markdown twins, head metadata, share cards): `docs/AGENTS.md`. It is a design document, not instructions for this repo.

## Member photos

New session, an election, or sitting members shown without a photo by `bun scripts/ingest.ts status`? Run `DATABASE_URL=… bun scripts/photos.ts` (read-only). It says who is missing and what to do next. Follow `docs/RUNBOOK.md`, "Member photos", before adding one: licence allow-list, credit required, crop and scale only, identity never from the face, and nothing from althingi.is without the owner's permission.
