# The Room

Built by **Treena Lynch** · [unconvinced.ai](https://unconvinced.ai)

A local, self-hosted chat room where one human directs two AI collaborators at once: one Claude model (Anthropic) and one GPT model (OpenAI). You name them yourself in `.env.local` (defaults: "Claude" and "GPT"). Both work in one shared project conversation with a shared Project Brain (Canon, Files, Decisions, Agents).

> Independent open-source project. Not affiliated with or endorsed by Anthropic or OpenAI. You bring your own API keys and pay your own usage.

## What it does

- **Route each message** to either AI or both (chips, or `@claude`, `@gpt` / `@chatgpt`, `@<the name you gave it>`, `@both`). Parallel replies never see each other until the next turn.
- **Cross-review:** one click asks the other AI to review or implement a reply, optionally on its deeper model.
- **Project Brain:** Canon (rules sent on every call), Decisions, pinned files, per-project model choice. An authority order tells both AIs what wins in a conflict.
- **Shared approvals:** the human and both AIs can approve messages, save Decisions and add Canon with plain-text directives (`[[APPROVE]]`, `[[DECISION: …]]`, `[[CANON: Title]] … [[/CANON]]`). Tags inside fenced, indented or inline Markdown code are removed before parsing. The human can remove anything.
- **Files:** paste, drop or attach text, images, PDFs and video (frames + transcript).
- **Tasks:** a task list in the left rail. You and both AIs can add and update tasks (`[[TASK: ...]]`, `[[TASK_UPDATE: ...]]`, `[[TASK_ARCHIVE: ...]]`); nothing is ever deleted, only archived. Open tasks ride along in the AIs' context.
- **Projects and Decisions:** switch projects from the header; archive old Decisions so they leave the list and the AIs' context (restorable).
- **Token tracker:** chat-size and cost gauges per AI, plus a spend badge in the header.
- **Compare models:** a pop-up listing each model's best use, speed, memory size, list price and typical reply cost (header More menu).
- **Handoffs:** save a chat as a reviewed handoff note (draft, preview, save) in the Room folder's `Shared` folder, so a new chat can pick up where the old one stopped.
- **Copy code** button on every code block.
- **Thread or Split view**, resizable/collapsible side panels, search, Markdown export, "Copy latest" for moving a round into another chat.

Names are display-only and live in your `.env.local` (`HUMAN_NAME`, `OPENAI_AGENT_NAME`, `ANTHROPIC_AGENT_NAME`); run `npm run restart` (or rebuild) after changing them. Internally the agents' ids are `chatgpt` and `claude`.

## Run it

Requires Node 22.13+ (it uses Node's built-in SQLite, so there is no native database driver to compile).

```bash
npm install
cp .env.example .env.local     # then put your two API keys in .env.local
npm run dev                    # http://127.0.0.1:3000
```

For daily use: `npm run build && npm start`. On Windows, `npm run restart` stops any running copy, rebuilds and starts one (PowerShell script in `scripts/`).

**Try it free first:** `MOCK_AGENTS=1 npm run dev` (PowerShell: `$env:MOCK_AGENTS=1; npm run dev`) streams fake replies with no API calls, so routing, Canon, Decisions, files, retry, stop and persistence can be tested without spending credits.

All settings are documented in `.env.example`.

## Models: everyday vs Deep

Every turn uses the cheaper everyday models (`gpt-6.1-sol`, `claude-sonnet-5-5`). The **Deep** chip next to the routing chips switches one message to the deep models (`gpt-6-astra`, `claude-opus-5-5`); the **Deep review** button on any AI message asks the other AI for a review on its deep model. Both pairs are changeable per project in Agents.

## Files the models can see

| Type | What the models get |
|---|---|
| Text (.md, .txt, scripts, .json, .csv…) | Full text (up to ~60k characters each) |
| Images (png, jpg, webp, gif, heic…) | The image itself, downscaled once to 1568 px (WebP) |
| PDFs (≤30 MB) | The PDF itself — both providers read text and page images |
| Video (mp4, mov, webm, mkv…) | 12 evenly spaced frames with timestamps + an audio transcript (OpenAI transcription). FFmpeg ships with the app (`ffmpeg-static`); nothing to install. |

**Two ways to share a file:**

- **Files tab → Upload:** pinned to every call (text, images, PDFs). Videos start unpinned because 12 frames on every call adds up.
- **Paperclip in the message box:** sent with that one message only, and re-sent while it is within the last 6 messages (`MEDIA_WINDOW`). Can be pinned later from the Files tab.

Claude calls use prompt caching on the system prompt and pinned files, so repeated pinned images cost much less after the first call. OpenAI caches long repeated prefixes automatically.

All data lives in `./data` (SQLite `room.db` + `uploads/`). Back up that folder to back up everything.

## Folders the AIs can use

Nothing is hardcoded. The owner picks folders in the app with the **Folders** button (a red banner asks until a Room folder is chosen). Choices are saved to `room.config.json`, which stays out of git.
1. **Room Code** (always on, read-only): the folder the Room runs from. Keys (`.env*`), conversations (`data/`), `room.config.json`, logs and build folders are hidden.
2. **Read-only folders** (any number): canon, reference files. The AIs can look, never change.
3. **Room folder** (one, read and write): the Room makes `Shared`, a folder for you, and one folder per AI inside it. Each AI writes only in its own folder and `Shared`; your folder and the other AI's are read-only to it. Add an AI in `lib/members.ts` and it gets a folder automatically.

Tools: `list_roots`, `list_dir`, `read_text`, `pdf_info`, `pdf_inventory`, `write_file` (text files only; create / overwrite / append), `make_folder`. Nothing can delete. Every call shows as a 🔧 line in the reply and is logged in the `tool_calls` table of `data/room.db`.

The folder settings screen and its API are for the human only; the AIs never see or call them.

Test without API cost: start a mock room (`MOCK_AGENTS=1`, `ROOM_DATA_DIR` and `ROOM_CONFIG` pointing at a scratch folder, port 3010), pick its folders, then `node scripts/test-tools.mjs`.

## How it maps to the spec

| Spec | Where |
|---|---|
| Routing chips, `@<name>` / `@gpt` / `@chatgpt` / `@claude` / `@both` in text | `components/Room.tsx` (`parseMentions`) |
| Parallel calls never see each other's new reply | `lib/run.ts` cuts history at the trigger message |
| Review / implement / send to both / continue | message buttons create routed turns (`mode: review`, `handoff`) |
| Layered context A–F | `lib/context.ts` (`buildRequest`) |
| Canon conflict rule + authority order | Layer A room rules in `lib/context.ts` |
| AgentAdapter interface | `lib/types.ts`, `lib/agents/adapters.ts` (OpenAI Responses API, Anthropic Messages API) |
| Streaming | SSE from `/api/projects/[id]/send` and `/api/messages/[id]/retry` |
| Stop / Retry | `/api/messages/[id]/stop`, `/retry` |
| Persistence | SQLite `lib/db.ts`; generation keeps going and saves even if the browser closes |
| Keys server-side only | read from env in server code only; the only `NEXT_PUBLIC_` value is your display name |
| Single-user / auth | binds to 127.0.0.1; optional `APP_PASSWORD` via `proxy.ts` |
| MVP+: promote to Canon/Decision, search, Markdown export, token display, model selector, summaries | included |

Adding another AI (Gemini, a local model…): see [CONTRIBUTING.md](CONTRIBUTING.md#adding-an-ai).

## Known limits of this version

- Video URLs (YouTube etc.) are not fetched; upload the file. Frames are evenly spaced, not scene-detected.
- Video transcription needs `OPENAI_API_KEY`; without it, frames are still sent.
- Token counts are shown; dollar cost is not (prices change, so no hard-coded rates).
- Summaries are manual (Agents tab → "Summarize older messages").
- `APP_PASSWORD` is basic protection for a home network. Put real auth and HTTPS in front before exposing it to the internet.

## Security

Security hardening after the v0.1.0 review:

- Requests must use `127.0.0.1:PORT` or `localhost:PORT` (PORT defaults to 3000). Mutating API requests require a matching `Origin`; JSON endpoints require `application/json`. Uploads use multipart form data. Command-line API clients must also supply the matching Origin header.
- Automatic saving is preserved by the owner's choice. Directive tags inside Markdown code examples are removed before parsing; plain-text directives still execute automatically. This reduces accidental execution of examples but does not prevent a malicious file from inducing a plain-text directive. Full human approval remains an optional follow-up, not an implemented protection.
- Uploaded HTML, SVG, PDFs, text, and original files download as attachments. Only server-decoded WebP image previews render inline. File responses use `nosniff`, a sandbox CSP, and `no-store`.
- Streaming uploads are limited to 32 MiB per file, 64 MiB per request, four files, and one upload/processing job at a time. Upload parsing has a 60-second deadline; each FFmpeg command has a 30-second timeout, video duration is limited to 30 minutes, and image input is limited to 40 megapixels. Failed requests remove their newly created files.
- Project IDs and upload paths are validated before writing; diagnostics no longer disclose key suffixes. Basic-password comparison uses fixed-size digests and constant-time comparison. HTTP Basic remains local-only; this is not an Internet authentication system.

See `SECURITY-REVIEW.md` for scope, regression checks, and remaining limits.

- Runs on `127.0.0.1` only. Your conversations, uploads and keys stay on your machine (`./data`, `.env.local`), both git-ignored.
- Messages and files you send go to Anthropic and OpenAI under your own API accounts.
- The AIs' folder tools only reach folders you picked. They cannot delete anything, write outside their own folder and `Shared`, or read keys and conversations in the code folder. Every call is logged.
- Do not expose it to the internet without real auth and HTTPS in front.
- Found a security problem? See [SECURITY.md](SECURITY.md).

## Contributing

Fork it, branch it, send a pull request. Start with [CONTRIBUTING.md](CONTRIBUTING.md): project layout, how to test for free with mock agents, and ideas that need building.

## License

[MIT](LICENSE). Dependencies keep their own licenses; `ffmpeg-static` downloads an FFmpeg binary at install time, which is licensed separately (GPL/LGPL).
