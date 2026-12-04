#!/usr/bin/env node
// Builds a Word document from the JSON produced by channel-transcripts.mjs.
// Usage: node scripts/build-transcripts-docx.mjs <transcripts.json> [out.docx] [--oldest-first]

import fs from "node:fs";
import {
  Document, Packer, Paragraph, TextRun, ExternalHyperlink, HeadingLevel, AlignmentType,
  Footer, Header, PageNumber, BorderStyle, TabStopType, LevelFormat,
} from "docx";

const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const oldestFirst = process.argv.includes("--oldest-first");
const titleFlag = process.argv.find((a) => a.startsWith("--title="));
const [inPath, outArg] = args;
if (!inPath) {
  console.error("Usage: node scripts/build-transcripts-docx.mjs <transcripts.json> [out.docx] [--oldest-first]");
  process.exit(1);
}
const data = JSON.parse(fs.readFileSync(inPath, "utf8"));
const outPath = outArg || inPath.replace(/\.json$/i, ".docx");

const FONT = "Arial";
const decode = (s) =>
  (s || "")
    .replace(/&amp;/g, "&")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    // Word rejects control characters in XML
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, "");

const videos = [...data.videos].sort((a, b) =>
  oldestFirst ? a.publishedAt.localeCompare(b.publishedAt) : b.publishedAt.localeCompare(a.publishedAt)
);

const fmtDate = (iso) => new Date(iso).toISOString().slice(0, 10);
const fmtDur = (s) => {
  if (s == null) return "n/a";
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
};
const fmtNum = (n) => (n == null ? "n/a" : n.toLocaleString("en-US"));

// Split one long caption blob into readable paragraphs (~700 chars, broken at a space).
function chunk(text, size = 700) {
  const out = [];
  let rest = text.trim();
  while (rest.length > size) {
    let cut = rest.lastIndexOf(". ", size);
    if (cut < size * 0.5) cut = rest.lastIndexOf(" ", size);
    if (cut <= 0) cut = size;
    out.push(rest.slice(0, cut + 1).trim());
    rest = rest.slice(cut + 1).trim();
  }
  if (rest) out.push(rest);
  return out;
}

const run = (text, opts = {}) => new TextRun({ text, font: FONT, ...opts });
const children = [];

// ---- Title block ----
const ok = videos.filter((v) => v.transcriptStatus === "ok").length;
children.push(
  new Paragraph({ heading: HeadingLevel.TITLE, children: [run(titleFlag ? titleFlag.slice(8) : `${decode(data.channel.title)} — Video Transcripts`)] }),
  new Paragraph({
    spacing: { after: 60 },
    children: [run(`Channel: ${decode(data.channel.title)}${data.channel.handle ? ` (${data.channel.handle})` : ""}`, { color: "444444" })],
  }),
  new Paragraph({
    spacing: { after: 60 },
    children: [run(`Videos: ${videos.length}   |   Transcripts available: ${ok}   |   Not available: ${videos.length - ok}`, { color: "444444" })],
  }),
  new Paragraph({
    spacing: { after: 240 },
    children: [run(`Generated ${fmtDate(new Date().toISOString())} from YouTube's public captions. Auto-generated captions may contain errors. Listed ${oldestFirst ? "oldest" : "newest"} first.`, { color: "444444", italics: true })],
  })
);

// ---- Index (static list, works in Word, Google Docs and LibreOffice alike) ----
children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, children: [run("Index")] }));
videos.forEach((v, i) => {
  children.push(
    new Paragraph({
      spacing: { after: 20 },
      tabStops: [{ type: TabStopType.RIGHT, position: 9360 }],
      children: [
        run(`${i + 1}. ${decode(v.title)}`, { size: 18 }),
        run(`\t${fmtDate(v.publishedAt)}`, { size: 18, color: "666666" }),
      ],
    })
  );
});

// ---- One section per video ----
videos.forEach((v, i) => {
  children.push(
    new Paragraph({
      heading: HeadingLevel.HEADING_1,
      pageBreakBefore: i === 0,
      children: [run(`${i + 1}. ${decode(v.title)}`)],
    }),
    new Paragraph({
      spacing: { after: 160 },
      children: [
        run(`${fmtDate(v.publishedAt)}   ·   ${fmtDur(v.durationSeconds)}   ·   ${fmtNum(v.viewCount)} views   ·   `, { size: 18, color: "666666" }),
        new ExternalHyperlink({
          link: `https://www.youtube.com/watch?v=${v.videoId}`,
          children: [run("Watch on YouTube", { size: 18, color: "0563C1", underline: {} })],
        }),
      ],
    })
  );
  if (v.transcriptStatus === "ok" && v.transcript) {
    for (const para of chunk(decode(v.transcript))) {
      children.push(new Paragraph({ spacing: { after: 120, line: 300 }, children: [run(para)] }));
    }
  } else {
    children.push(
      new Paragraph({
        spacing: { after: 120 },
        children: [run(`(No transcript available${v.error ? `: ${decode(v.error).split("\n")[0].slice(0, 160)}` : ""})`, { italics: true, color: "888888" })],
      })
    );
  }
});

const doc = new Document({
  creator: "youtube-mcp-server",
  title: titleFlag ? titleFlag.slice(8) : `${decode(data.channel.title)} — Video Transcripts`,
  styles: {
    default: { document: { run: { font: FONT, size: 22 } } },
    paragraphStyles: [
      { id: "Title", name: "Title", basedOn: "Normal", next: "Normal", quickFormat: true,
        run: { font: FONT, size: 48, bold: true, color: "1F3864" },
        paragraph: { spacing: { before: 0, after: 200 }, keepNext: true } },
      { id: "Heading1", name: "Heading 1", basedOn: "Normal", next: "Normal", quickFormat: true,
        run: { font: FONT, size: 28, bold: true, color: "1F3864" },
        paragraph: {
          spacing: { before: 480, after: 80 }, keepNext: true, outlineLevel: 0,
          border: { top: { style: BorderStyle.SINGLE, size: 6, color: "BFBFBF", space: 8 } },
        } },
    ],
  },
  sections: [{
    properties: { page: { size: { width: 12240, height: 15840 }, margin: { top: 1440, right: 1440, bottom: 1440, left: 1440 } } },
    headers: { default: new Header({ children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [run(decode(data.channel.title), { size: 16, color: "888888" })] })] }) },
    footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [run("Page ", { size: 16, color: "888888" }), new TextRun({ children: [PageNumber.CURRENT], font: FONT, size: 16, color: "888888" })] })] }) },
    children,
  }],
});

fs.writeFileSync(outPath, await Packer.toBuffer(doc));
console.error(`Wrote ${outPath} (${(fs.statSync(outPath).size / 1048576).toFixed(1)} MB, ${videos.length} videos, ${ok} with transcripts)`);
