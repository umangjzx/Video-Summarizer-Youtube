# youtube-mcp-server

A remote MCP server that wraps the YouTube Data API v3, for use as a **Custom Connector** in Claude Cowork / Claude Desktop / claude.ai.

> **Setting this up on a new machine, or handing it to an AI agent?** Give it [`AGENT-SETUP.md`](AGENT-SETUP.md): a
> step-by-step guide with rules, verification and troubleshooting. `npm run verify` checks that a running server works.

## How it works, end to end

There are three ways to use the same code: ask Claude through the **connector** (A), run a **local digest CLI** (B), or
download a **whole channel's transcripts into Word files** (C). All three share the library code in `src/lib/`.

### The pieces and where each one runs

| Piece | Runs on | Job |
|---|---|---|
| Claude (claude.ai / Desktop / Cowork) | Anthropic's cloud | Understands your request, decides which tools to call, writes the summaries |
| ngrok tunnel | ngrok's edge, forwarding to your PC | Gives your local server a public HTTPS address (`https://<your-domain>/mcp`) |
| This server (`src/`) | **Your computer**, port 8080 | Exposes the YouTube tools over MCP; the only place your API key lives |
| YouTube Data API v3 | Google | Search, video stats, channel uploads (uses your daily quota) |
| YouTube caption endpoint (unofficial) | YouTube | Transcript text, no key and no quota; works from home IPs, blocked from cloud IPs |

The server runs on your own machine on purpose: transcripts only work reliably from a residential IP (see the
limitation below), and the API key never leaves your computer.

### A. Asking Claude through the connector

```
 You ──prompt──► Claude (cloud)
                   │  decides: search → stats → transcripts → summarize
                   ▼  MCP over HTTPS  (POST /mcp)
              ngrok tunnel ──► your PC :8080
                                 │
                                 ▼  src/app.js (Express)
                      1. CORS headers (the browser-based client needs them)
                      2. optional bearer-token check (MCP_AUTH_TOKEN)
                      3. builds a fresh MCP server + transport for THIS request (stateless)
                      4. runs the tool the caller asked for
                                 │
                 ┌───────────────┴────────────────┐
                 ▼                                ▼
        src/lib/youtube.js                src/lib/transcripts.js
   YouTube Data API v3 (needs key)     youtube-transcript → public caption endpoint
   search, details, uploads, captions   English first; falls back to another language
   records quota → .quota-usage.json    and flags it `needsTranslation: true`
                 └───────────────┬────────────────┘
                                 ▼  JSON text result, back the same way
 You ◄──summary / Artifact / PDF── Claude writes the answer from the results
```

Step by step, for a request like *"summarize this week's videos about X"*:

1. **You** ask Claude in the conversation (with the connector enabled).
2. **Claude** follows the `video-digest` skill (`skills/video-digest/SKILL.md`): check quota (`get_quota_status`),
   search **once** (`search_videos`, the expensive call), optionally add view counts (`get_video_details`), then fetch
   transcripts in batches of 10–15 (`get_transcripts_bulk`), summarizing each batch before asking for the next.
3. **Each tool call** is an HTTPS request to your tunnel URL. ngrok forwards it to port 8080 on your PC, where
   `src/app.js` handles it as described in the diagram and returns a JSON result.
4. **Claude** reads the results, writes the summaries (translating any `needsTranslation` transcript to English),
   groups the videos by category, and delivers the digest as chat text, an Artifact page or a PDF.
5. **Gaps are reported**: videos with no captions get a title/description-only summary and are counted separately.

What keeps it running: `npm run watch` (`scripts/watchdog.mjs`) starts the server and ngrok and restarts either one
if it crashes; the server logs stray errors instead of exiting; `npm run verify` checks that a running server (local
or through the tunnel) answers correctly; `npm test` runs the automated tests.

### B. Local digest CLI (no Claude connector needed)

```
npm run digest -- "topic" --days 7 --max 100
   scripts/digest.mjs: search → stats → transcripts          ──►  digest-<topic>-<date>.json
   Claude (or you) reads the JSON and writes summaries.json  ──►  { "<videoId>": "summary" }
   scripts/render-digest.mjs  ──► interactive HTML page
   scripts/render-pdf.mjs     ──► PDF
```

### C. A whole channel's transcripts into Word documents

```
node scripts/channel-transcripts.mjs @handle transcripts.json
   1. resolve the @handle to a channel                  (channels.list, 1 quota unit)
   2. list every upload                                 (playlistItems, 1 unit per 50 videos)
   3. fetch dates / views / duration                    (videos.list, 1 unit per 50)
   4. fetch each English transcript one at a time with a small random delay, retrying once;
      progress is saved every few videos, so an interrupted run resumes where it stopped
node scripts/build-transcripts-docx.mjs transcripts.json transcripts.docx     ──► transcripts as Word
   (optional) Claude writes summaries.json from the transcripts
node scripts/build-summary-docx.mjs transcripts.json summaries.json summaries.docx   ──► summaries as Word
```

To cover only some videos (for example one game or season), filter the `videos` array in `transcripts.json` first;
both builders only include what is in the file.

### Where state lives

| File | What it holds | Committed? |
|---|---|---|
| `.env` | `YOUTUBE_API_KEY` (and optional `MCP_AUTH_TOKEN`, `PORT`) | No (gitignored) |
| `.quota-usage.json` | Today's YouTube quota usage, resets at midnight Pacific Time; shared by the server and the CLIs | No |
| `logs/watchdog.log` | Start / crash / restart history of the server and tunnel | No |
| `digest-*.json`, `transcripts-*.json`, `*.docx` | Generated reports and documents | No |

## What it gives Claude

- `search_videos` — search by keyword, optional date range, sort order (relevance/date/viewCount). Supports up to 100 results per call via automatic pagination.
- `get_video_details` — batch view/like/comment counts + duration for up to 50 videos in 1 call
- `get_channel_uploads` — list recent uploads from a known channel
- `list_captions` — check whether captions exist (official API, metadata only)
- `get_transcript` — fetch transcript text for a single video (unofficial, see below)
- `get_transcripts_bulk` — fetch transcripts for up to 15 videos in one call (unofficial, see below)
- `get_quota_status` — check today's cumulative YouTube API quota usage before running a large search

## Transcripts: official vs unofficial

The official YouTube Data API only lets you **download** caption text for videos you own, via OAuth.
`list_captions` uses this official API and can confirm captions *exist* for any video, but can't fetch third-party transcript text.

`get_transcript` / `get_transcripts_bulk` instead pull from YouTube's **public caption/timedtext endpoint** — the same
mechanism the video player itself uses to render captions on-screen. No OAuth or API key required, no quota cost, and it
works for third-party videos with public/auto-generated captions. This is **not part of the official Data API** and is
outside YouTube's documented terms for programmatic access:
- It can silently break if YouTube changes its page structure.
- It fails cleanly (returns `available: false` with an error message) for videos with captions disabled, no captions, or private/restricted videos — this doesn't fail the whole batch in `get_transcripts_bulk`.

### Known limitation: unreliable from cloud hosts (Render/Railway/etc.)

In practice, YouTube's anti-bot system treats requests from shared datacenter IPs (Railway, Render, AWS, GCP, ...) with
far more suspicion than residential IPs. Testing this server deployed on Railway: transcript fetches for real-world
videos failed almost every time with `"YouTube is receiving too many requests from this IP and now requires solving a
captcha"`, regardless of throttling/sequencing — while the exact same calls succeeded 100% of the time run locally from
a residential connection. (One globally-scraped test video, `dQw4w9WgXcQ`, consistently succeeds even from the cloud —
almost certainly because it's cached/whitelisted from being the most-used scraping test video on the internet. It is
not representative of real videos.)

**Practical implication:** treat `get_transcript`/`get_transcripts_bulk` as best-effort when called through a remote
deployment. For a Custom Connector used by Cowork, expect transcript-based summaries to mostly fall back to
metadata-only (title/description) — the `video-digest` skill already does this gracefully. If you need reliable
transcript-depth summaries, run that part of the workflow from a local session (e.g. Claude Code on your own machine)
instead of through the remote connector, or route the server's outbound requests through a residential/rotating proxy
(added cost/complexity, not implemented here).

For a batch workflow of 80-100 videos: call `search_videos` once (up to 100 results = 2 pages = 200 quota units), then call
`get_transcripts_bulk` in batches of ~10-15 video IDs, summarizing each batch before requesting the next rather than
pulling all transcripts into context at once. Expect most of those transcript calls to fail if run through the remote
connector — plan for a metadata-only digest as the realistic baseline.

## Local digest CLI

For batch video-digest workflows (e.g. "summarize 100 videos about X from the past week"), don't drive the MCP
tools by hand — use `scripts/digest.mjs` directly. It shares the same library code as the server (`src/lib/`), runs
from your own machine so transcript fetching actually works (see limitation above), and writes one JSON report file
instead of requiring dozens of manual tool calls.

```bash
npm run digest -- "AI stock market analysis" --days 7 --max 100
```

This searches the last 7 days (up to 100 results), fetches stats and transcripts for every result, and writes
`digest-ai-stock-market-analysis-<date>.json` with one entry per video (metadata + transcript where available).
Turning that report into an actual written digest/summary is a separate step — hand the file to Claude ("read
`digest-*.json` and write me a summary of each video") or write your own summarizer against it.

Options: `--after`/`--before` (explicit ISO date range, overrides `--days`), `--order` (`date`/`relevance`/`viewCount`/`rating`),
`--lang` (preferred transcript language), `--max-chars` (per-transcript truncation, default 20000), `--skip-details`,
`--skip-transcripts`, `--out <path>`. Run `node scripts/digest.mjs --help` for the full list.

### Rendering the report as a styled digest page

`scripts/render-digest.mjs` turns a `digest-*.json` report into the same filterable/sortable HTML page shown earlier
in this project (search box, transcript-only/exclude-Shorts toggles, sort by date or views). It only handles the
mechanical merge + render — the actual summary text for each video still needs to be written by something that can
read and understand the transcripts (Claude, in practice):

```bash
npm run digest -- "AI stock market analysis" --days 7 --max 100
# → have Claude read digest-*.json and write a { "<videoId>": "summary text" } map, save as summaries.json
node scripts/render-digest.mjs digest-ai-stock-market-analysis-2026-07-08.json summaries.json digest.html
```

Run without `summaries.json` and it still renders, falling back to a truncated description per video — useful for a
quick look at what a search returned before spending effort writing real summaries.

### Rendering as a PDF instead

`scripts/render-pdf.mjs` takes the same two inputs (report + summaries) and produces a print/share-friendly PDF
instead of an interactive page — one entry per video (title linked to the video, channel/date/views line, summary
paragraph), paginated automatically:

```bash
node scripts/render-pdf.mjs digest-ai-stock-market-analysis-2026-07-08.json summaries.json digest.pdf
```

This uses `pdfkit` (pure JS, no Python/browser dependency) rather than converting the HTML page — it's a simpler,
text-flow layout, not a pixel copy of the interactive digest.

## Quota tracking

Every real API call (`search_videos`, `get_video_details`, `get_channel_uploads`, `list_captions`) is recorded against
the actual per-endpoint cost (`search.list` = 100 units, `videos`/`channels`/`playlistItems` = 1 unit, `captions.list`
= 50 units) in a local `.quota-usage.json` file, reset at midnight **Pacific Time** — that's when YouTube's quota
actually resets, not local midnight. Transcript fetching (`get_transcript`/`get_transcripts_bulk`) doesn't touch this
at all since it's not part of the official API.

- Call the `get_quota_status` tool (from Claude/Cowork) or check the end of any `digest.mjs` run to see cumulative
  usage for the day.
- The server logs a warning to stderr once usage crosses 80% of the 10,000/day limit.
- This is shared state: the CLI and the server both read/write the same file, so usage accumulates correctly no
  matter which one you used.

## 1. Get a YouTube API key (free)

1. Go to console.cloud.google.com → create/select a project
2. APIs & Services → Library → enable "YouTube Data API v3"
3. APIs & Services → Credentials → Create Credentials → API Key
4. (Recommended) Restrict the key to the YouTube Data API v3

Quota: one 10,000 units/day pool shared by everything. `search.list` is by far the most expensive call at **100 units per
page of up to 50 results** (so about 100 pages/day at most), `captions.list` costs 50, and `videos` / `channels` /
`playlistItems` cost 1. `get_video_details` and `get_channel_uploads` are therefore cheap, and transcripts cost nothing.
Budget your searches accordingly.

## 2. Run it locally to test

```bash
npm install
cp .env.example .env   # then edit .env and paste in your real key
npm start
```

The server (and the digest CLI below) load `.env` automatically via `dotenv` — no need to `export` the key manually
in every shell session. `.env` is gitignored; never commit your real key.

Confirm it boots and lists tools:
```bash
curl -s -X POST http://localhost:8080/mcp \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

## 3. Expose it publicly

Cowork's custom connectors are **remote** — Anthropic's servers connect to your server over the public internet, not
your laptop directly. Two options, with a real tradeoff:

### Option A: Deploy to a cloud host (Render, Railway, Fly.io, a VPS)

Simple, always-on, no need to keep your own machine running. Set `YOUTUBE_API_KEY` (and optionally `PORT`) as
environment variables on the host. **But**: transcript fetching (`get_transcript`/`get_transcripts_bulk`) gets
CAPTCHA-blocked reliably from shared cloud/datacenter IPs — see the limitation above. Use this if you're fine with
metadata-only summaries through Cowork.

### Option B: Tunnel your own machine (real transcripts work)

Run the actual server on your own computer and expose it via a tunnel, so outbound requests to YouTube come from your
residential IP instead of a datacenter's. Same server, same code — just hosted from home.

1. Install [ngrok](https://ngrok.com/download) (get past any antivirus false-positive warning yourself — this is a
   known issue with ngrok specifically, not a sign the official binary is actually malicious).
2. Sign up free at ngrok.com, grab an authtoken from the dashboard, run `ngrok config add-authtoken <token>`.
3. Reserve a free static domain in the dashboard's **Domains** section (Universal Gateway) — a random domain resets
   every time you restart the tunnel, so a static one means you configure the Cowork connector URL once and it keeps
   working.
4. Edit the `tunnel` script in `package.json` (and `NGROK_DOMAIN` in `scripts/watchdog.mjs`, if using it) to use your
   static domain, then run one of:
   ```bash
   npm run tunnel   # starts server + ngrok together once, via `concurrently`. Stop both with Ctrl+C.
   npm run watch    # same, but auto-restarts either process if it crashes, with backoff. Recommended.
   ```
   `npm run watch` runs `scripts/watchdog.mjs`, which supervises the server and tunnel indefinitely instead of just
   launching them once — a transient crash (an unhandled exception, ngrok hiccup, network blip) gets auto-recovered
   within a few seconds instead of silently taking the connector down until you notice and restart manually. Logs go
   to `logs/watchdog.log` as well as the console.

Your machine, the server process, and the tunnel all need to be running whenever you want to use the Cowork connector
— if you close your laptop, the connector will fail until you start it again. `npm run watch` doesn't survive a full
reboot on its own; pair it with a Windows Scheduled Task (Task Scheduler → run at log-on) if you want that too.

Either way, your MCP endpoint is `https://<your-domain>/mcp`.

## 4. Add it as a Custom Connector

In Claude (claude.ai, Desktop, or Cowork):
1. Settings → Connectors → Add custom connector
2. Enter your server URL — **including the `/mcp` path**: `https://your-app.your-host.com/mcp`. The dialog can render
   the saved URL without the path in its detail view, which is misleading — if the connector fails to register, double
   check the URL field genuinely ends in `/mcp` before troubleshooting anything else.
3. As of this writing, the custom connector dialog only supports **no auth** or full **OAuth (Client ID/Secret)** —
   there is no field for a static bearer token. If you set `MCP_AUTH_TOKEN` on your host, Claude has no way to send it
   and every call will 401. For a personal/single-user connector, the practical option is to leave `MCP_AUTH_TOKEN`
   unset (no auth) rather than implement full OAuth. Also turn off "Individual sign-in" in the connector's advanced
   settings — leaving it on makes Claude attempt an OAuth handshake your server doesn't implement, which surfaces as a
   "couldn't register with sign-in service" error even when the server itself is reachable.
4. The server must send CORS headers (already handled in `src/app.js`) since the connecting client calls it
   cross-origin — without this, connection attempts fail client-side with a generic, hard-to-diagnose error.
5. Enable the connector for your conversation/Cowork task via the "+" → Connectors menu

## 5. Use it

Once enabled, your `video-research` skill (or any conversation) can call these tools directly instead of relying purely on browsing — ask Claude to use them, or reference them explicitly if it doesn't pick them up automatically:

> "Use the youtube-mcp-server tools to search for videos on [topic] published in [date range], then get view counts for the results."

## Channel transcripts to Word documents

Three scripts download every upload of a channel and turn it into Word files (see "How it works, end to end", path C).
They use the YouTube Data API (about 1 quota unit per 50 videos listed) and the same unofficial caption endpoint as
the server, so run them from a residential connection. English captions are requested by default (`--lang=xx` to
change it).

```bash
node scripts/channel-transcripts.mjs @channelhandle transcripts.json     # resumable; saves progress as it goes
node scripts/build-transcripts-docx.mjs transcripts.json transcripts.docx
node scripts/build-summary-docx.mjs transcripts.json summaries.json summaries.docx --overview=overview.json
```

`summaries.json` is `[{ "videoId", "summary", "keyPoints": [] }]` (one entry per video) and the optional
`overview.json` is `{ "intro", "themes": [{ "heading", "text" }] }`. Both builders accept `--title="..."` and
`--oldest-first`. Generated JSON and `.docx` files are gitignored.
