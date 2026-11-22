# Contributing to The Room

Thanks for looking. Forks, branches, issues and pull requests are all welcome.

## Get it running

```bash
git clone https://github.com/<you>/the-room.git   # your fork
cd the-room
npm install
cp .env.example .env.local
MOCK_AGENTS=1 npm run dev          # fake AI replies, no API keys, no cost
```

PowerShell: `$env:MOCK_AGENTS=1; npm run dev`. Add real keys to `.env.local` only when you want real replies.

## Before you open a pull request

- `npm run typecheck` passes.
- You tested with `MOCK_AGENTS=1`. If you touched the folder tools, run `node scripts/test-tools.mjs` against a mock room (see the comment at the top of the script).
- One change per PR, with a short note on what it fixes and how you checked it.
- **No personal data and no machine-specific paths** in code, docs, examples or tests. Anything local (folders, names, keys) belongs in git-ignored files: `.env.local`, `room.config.json`, `data/`.

## Where things live

| Folder | What's in it |
|---|---|
| `app/` | Next.js pages and API routes (`app/api/...`) |
| `components/` | The UI: `Room.tsx` (main screen), `Brain.tsx` (Canon/Files/Decisions/Agents), `Folders.tsx` (folder picker) |
| `lib/agents/adapters.ts` | One adapter per AI provider (streaming, tool calls, retries) |
| `lib/context.ts` | Builds what each AI sees: room rules, canon, decisions, files, recent messages |
| `lib/run.ts` | Runs the AIs for a message and streams to the browser |
| `lib/tools/` | Folder tools and their sandbox (`fs-tools.ts`), folder settings (`config.ts`) |
| `lib/members.ts` | Who is in the room |
| `lib/db.ts` | SQLite schema and queries |
| `scripts/` | Restart helper, build guard, tool tests |

## Adding an AI

1. Add its id to `AgentId` in `lib/types.ts` and its display name to `lib/members.ts`. It gets its own folder in the Room folder automatically.
2. Write an `AgentAdapter` in `lib/agents/adapters.ts` (stream text as `delta` events, then `done`; handle tool calls like the two existing adapters).
3. The UI still lists the two current AIs by hand in a few places (`components/Room.tsx`, `components/ui.tsx`). Making that list come from `lib/members.ts` is a good first PR.

## Ideas that need building

- UI that reads the member list instead of hardcoding two AIs.
- A "Needs you" side panel: things the AIs are waiting on the human for, with approvals (publish, spend, delete) shown separately.
- A status/task file per project, kept in the Room folder, that survives restarts.
- PDF and image tools that write new copies into the Room folder (originals untouched).
- Cross-platform `npm run restart` (it is PowerShell-only today).
- Tests beyond the folder-tool smoke test.

## Ground rules

- Be kind and specific in reviews: name the issue, why it matters, the fix.
- Security first: the AIs must never get a path to delete files, read keys, or reach folders the human didn't pick.
