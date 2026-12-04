#!/usr/bin/env node
// Fetches EVERY upload of a YouTube channel plus each video's transcript, saving to a JSON file.
// Resumable: re-running skips videos already fetched in the output file.
//
// Usage: node scripts/channel-transcripts.mjs <@handle|channelId> [out.json]
//   e.g. node scripts/channel-transcripts.mjs @lukedoesrobotics
//
// Quota: ~1 unit to resolve the channel + 1 per 50 videos listed + 1 per 50 for details. Transcripts are free.

import fs from "node:fs";
import { requireApiKey } from "../src/lib/env.js";
import { ytFetch, getVideoDetailsBulk } from "../src/lib/youtube.js";
import { fetchTranscriptText } from "../src/lib/transcripts.js";

// --lang=xx picks the caption language (default "en"). Without an explicit language YouTube may
// serve an auto-translated track (e.g. Arabic) based on the caller's locale, so always ask for one.
const LANG = (process.argv.find((a) => a.startsWith("--lang=")) || "--lang=en").slice(7);
const [, , target, outArg] = process.argv.filter((a) => !a.startsWith("--"));
if (!target) {
  console.error("Usage: node scripts/channel-transcripts.mjs <@handle|channelId> [out.json] [--lang=en]");
  process.exit(1);
}
const apiKey = requireApiKey();
const outPath = outArg || `transcripts-${target.replace(/^@/, "")}.json`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const save = (data) => fs.writeFileSync(outPath, JSON.stringify(data, null, 2));

let data = fs.existsSync(outPath) ? JSON.parse(fs.readFileSync(outPath, "utf8")) : null;

if (!data) {
  // 1. Resolve the channel
  const params = { part: "snippet,contentDetails,statistics" };
  if (target.startsWith("@")) params.forHandle = target;
  else params.id = target;
  const ch = await ytFetch(apiKey, "channels", params);
  const channel = ch.items?.[0];
  if (!channel) {
    console.error(`Channel not found for "${target}".`);
    process.exit(1);
  }
  console.error(`Channel: ${channel.snippet.title} (${channel.id}) — ${channel.statistics.videoCount} videos reported`);

  // 2. List all uploads
  const uploadsId = channel.contentDetails.relatedPlaylists.uploads;
  const ids = [];
  let pageToken;
  do {
    const page = await ytFetch(apiKey, "playlistItems", {
      part: "contentDetails",
      playlistId: uploadsId,
      maxResults: 50,
      pageToken,
    });
    for (const it of page.items || []) ids.push(it.contentDetails.videoId);
    pageToken = page.nextPageToken;
  } while (pageToken);
  console.error(`Listed ${ids.length} uploads.`);

  // 3. Details (title, date, views, duration)
  const details = await getVideoDetailsBulk(apiKey, ids);
  const byId = new Map(details.map((d) => [d.videoId, d]));
  const videos = ids.map((id) => byId.get(id)).filter(Boolean);
  videos.sort((a, b) => a.publishedAt.localeCompare(b.publishedAt)); // oldest first

  data = {
    channel: { id: channel.id, title: channel.snippet.title, handle: channel.snippet.customUrl, reportedVideoCount: Number(channel.statistics.videoCount) },
    fetchedAt: new Date().toISOString(),
    videos: videos.map((v) => ({ ...v, transcript: null, transcriptStatus: "pending" })),
  };
  save(data);
}

// 4. Transcripts, sequential with jitter; retry once; save progress as we go
const todo = data.videos.filter((v) => v.transcriptStatus === "pending" || v.transcriptStatus === "error");
console.error(`Fetching transcripts for ${todo.length} of ${data.videos.length} videos...`);
let done = 0;
for (const v of todo) {
  let lastErr;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const r = await fetchTranscriptText(v.videoId, LANG);
      v.transcript = r.transcript;
      v.language = r.language;
      if (r.needsTranslation) {
        // The server's fetch falls back to another language when the requested one is missing.
        v.transcriptStatus = "no-english";
        v.error = `No ${LANG} captions; only "${r.language}" available`;
      } else {
        v.transcriptStatus = "ok";
        delete v.error;
      }
      break;
    } catch (e) {
      lastErr = e.message;
      if (attempt < 2) await sleep(3000);
    }
  }
  if (v.transcriptStatus !== "ok") {
    v.transcriptStatus = /disabled|no transcript|not available/i.test(lastErr || "") ? "unavailable" : "error";
    v.error = lastErr;
  }
  done++;
  console.error(`[${done}/${todo.length}] ${v.videoId} ${v.transcriptStatus} — ${v.title.slice(0, 60)}`);
  if (done % 5 === 0) save(data);
  await sleep(500 + Math.floor(Math.random() * 600));
}
save(data);

const count = (s) => data.videos.filter((v) => v.transcriptStatus === s).length;
console.error(`Done. ok=${count("ok")} unavailable=${count("unavailable")} error=${count("error")} -> ${outPath}`);
