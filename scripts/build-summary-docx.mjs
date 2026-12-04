#!/usr/bin/env node
// Builds a Word document of video summaries.
// Usage: node scripts/build-summary-docx.mjs <transcripts.json> <summaries.json> <out.docx> [--overview=overview.json] [--oldest-first]
//   summaries.json: [{videoId, summary, keyPoints[]}]
//   overview.json:  {intro: "text", themes: [{heading, text}]}   (optional)

import fs from "node:fs";
import {
  Document, Packer, Paragraph, TextRun, ExternalHyperlink, HeadingLevel, AlignmentType,
  Footer, Header, PageNumber, BorderStyle, LevelFormat,
} from "docx";

const flags = process.argv.slice(2).filter((a) => a.startsWith("--"));
const [transcriptsPath, summariesPath, outPath] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
if (!transcriptsPath || !summariesPath || !outPath) {
  console.error("Usage: node scripts/build-summary-docx.mjs <transcripts.json> <summaries.json> <out.docx> [--overview=overview.json] [--oldest-first]");
  process.exit(1);
}
const oldestFirst = flags.includes("--oldest-first");
const titleFlag = flags.find((f) => f.startsWith("--title="));
const overviewFlag = flags.find((f) => f.startsWith("--overview="));
const overview = overviewFlag ? JSON.parse(fs.readFileSync(overviewFlag.slice(11), "utf8")) : null;

const data = JSON.parse(fs.readFileSync(transcriptsPath, "utf8"));
const summaries = new Map(JSON.parse(fs.readFileSync(summariesPath, "utf8")).map((s) => [s.videoId, s]));

const FONT = "Arial";
const clean = (s) => (s || "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, "");
const fmtDate = (iso) => new Date(iso).toISOString().slice(0, 10);
const fmtDur = (s) => {
  if (s == null) return "n/a";
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
};
const fmtNum = (n) => (n == null ? "n/a" : n.toLocaleString("en-US"));
const run = (text, opts = {}) => new TextRun({ text: clean(text), font: FONT, ...opts });

const videos = [...data.videos].sort((a, b) =>
  oldestFirst ? a.publishedAt.localeCompare(b.publishedAt) : b.publishedAt.localeCompare(a.publishedAt)
);
const missing = videos.filter((v) => !summaries.has(v.videoId));
if (missing.length) {
  console.error(`ERROR: ${missing.length} videos have no summary, e.g. ${missing[0].videoId} (${missing[0].title})`);
  process.exit(1);
}

const DOC_TITLE = titleFlag ? titleFlag.slice(8) : `${data.channel.title} — Video Summaries`;
const children = [];
const first = fmtDate(videos[oldestFirst ? 0 : videos.length - 1].publishedAt);
const last = fmtDate(videos[oldestFirst ? videos.length - 1 : 0].publishedAt);

children.push(
  new Paragraph({ heading: HeadingLevel.TITLE, children: [run(DOC_TITLE)] }),
  new Paragraph({ spacing: { after: 60 }, children: [run(`Channel: ${data.channel.title}`, { color: "444444" })] }),
  new Paragraph({ spacing: { after: 60 }, children: [run(`${videos.length} videos published ${first} to ${last}`, { color: "444444" })] }),
  new Paragraph({
    spacing: { after: 240 },
    children: [run(`Summaries are generated from YouTube's auto-captions and may contain errors. Listed ${oldestFirst ? "oldest" : "newest"} first.`, { color: "444444", italics: true })],
  })
);

if (overview) {
  children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, pageBreakBefore: false, children: [run("Overview")] }));
  if (overview.intro) children.push(new Paragraph({ spacing: { after: 160, line: 300 }, children: [run(overview.intro)] }));
  for (const t of overview.themes || []) {
    children.push(
      new Paragraph({ heading: HeadingLevel.HEADING_2, children: [run(t.heading)] }),
      new Paragraph({ spacing: { after: 120, line: 300 }, children: [run(t.text)] })
    );
  }
}

children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, pageBreakBefore: true, children: [run("Video summaries")] }));

videos.forEach((v, i) => {
  const s = summaries.get(v.videoId);
  children.push(
    new Paragraph({ heading: HeadingLevel.HEADING_2, children: [run(`${i + 1}. ${v.title}`)] }),
    new Paragraph({
      spacing: { after: 100 },
      children: [
        run(`${fmtDate(v.publishedAt)}   ·   ${fmtDur(v.durationSeconds)}   ·   ${fmtNum(v.viewCount)} views   ·   `, { size: 18, color: "666666" }),
        new ExternalHyperlink({
          link: `https://www.youtube.com/watch?v=${v.videoId}`,
          children: [run("Watch on YouTube", { size: 18, color: "0563C1", underline: {} })],
        }),
      ],
    }),
    new Paragraph({ spacing: { after: 80, line: 300 }, children: [run(s.summary)] })
  );
  for (const kp of s.keyPoints || []) {
    children.push(
      new Paragraph({
        numbering: { reference: "bullets", level: 0 },
        spacing: { after: 40, line: 280 },
        children: [run(kp, { size: 21 })],
      })
    );
  }
});

const doc = new Document({
  creator: "youtube-mcp-server",
  title: DOC_TITLE,
  numbering: {
    config: [{
      reference: "bullets",
      levels: [{ level: 0, format: LevelFormat.BULLET, text: "•", alignment: AlignmentType.LEFT,
        style: { paragraph: { indent: { left: 540, hanging: 270 } } } }],
    }],
  },
  styles: {
    default: { document: { run: { font: FONT, size: 22 } } },
    paragraphStyles: [
      { id: "Title", name: "Title", basedOn: "Normal", next: "Normal", quickFormat: true,
        run: { font: FONT, size: 48, bold: true, color: "1F3864" },
        paragraph: { spacing: { before: 0, after: 200 }, keepNext: true } },
      { id: "Heading1", name: "Heading 1", basedOn: "Normal", next: "Normal", quickFormat: true,
        run: { font: FONT, size: 32, bold: true, color: "1F3864" },
        paragraph: { spacing: { before: 360, after: 160 }, keepNext: true, outlineLevel: 0 } },
      { id: "Heading2", name: "Heading 2", basedOn: "Normal", next: "Normal", quickFormat: true,
        run: { font: FONT, size: 25, bold: true, color: "1F3864" },
        paragraph: {
          spacing: { before: 360, after: 60 }, keepNext: true, outlineLevel: 1,
          border: { top: { style: BorderStyle.SINGLE, size: 6, color: "BFBFBF", space: 8 } },
        } },
    ],
  },
  sections: [{
    properties: { page: { size: { width: 12240, height: 15840 }, margin: { top: 1440, right: 1440, bottom: 1440, left: 1440 } } },
    headers: { default: new Header({ children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [run(data.channel.title, { size: 16, color: "888888" })] })] }) },
    footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [run("Page ", { size: 16, color: "888888" }), new TextRun({ children: [PageNumber.CURRENT], font: FONT, size: 16, color: "888888" })] })] }) },
    children,
  }],
});

fs.writeFileSync(outPath, await Packer.toBuffer(doc));
console.error(`Wrote ${outPath} (${(fs.statSync(outPath).size / 1048576).toFixed(1)} MB, ${videos.length} summaries)`);
