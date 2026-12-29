// English demo recording (TAO_LANG=en) → 1920×1080 product-demo video.
//
// Story (~60s): title → connect → live fleet → plan a briefing job → work
// → real browser with results → briefing → second example (dataset) → close.
//
// The app is recorded alone at the same aspect ratio as the on-screen panel.
// Captions live in a band below the app so they never cover the UI. A JSON
// timeline + the raw uncaptioned capture stay in recordings/ so captions can
// be restyled later without re-recording.
//
// VIDEO_ONLY=1  replace only docs/media/demo-short.mp4 + README demo label
// RESTYLE=1     recompose from recordings/portfolio-raw-latest.webm +
//               recordings/portfolio-timeline-latest.json (no fleet)
//
// Prerequisites (recording): make fleet-down && make fleet-up, make orchestrator,
// Claude credentials, Playwright Chromium, ffmpeg. Prefer: make portfolio-demo
import { chromium } from "playwright";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const REC = path.resolve(ROOT, "recordings");
const ASSETS = path.resolve(ROOT, "docs/assets");
const MEDIA = path.resolve(ROOT, "docs/media");
const STAMP = new Date().toISOString().replace(/[:.]/g, "-");
const STAGING = path.join(REC, `portfolio-staging-${STAMP}`);
const STAGE_ASSETS = path.join(STAGING, "assets");
const STAGE_MEDIA = path.join(STAGING, "media");
const STAGE_FRAMES = path.join(STAGING, "frames");
const STAGE_README = path.join(STAGING, "README.md");
const VIDEO_ONLY = /^(1|true|yes)$/i.test(String(process.env.VIDEO_ONLY || ""));
const RESTYLE = /^(1|true|yes)$/i.test(String(process.env.RESTYLE || ""));

for (const dir of [STAGE_ASSETS, STAGE_MEDIA, STAGE_FRAMES, REC]) fs.mkdirSync(dir, { recursive: true });
fs.copyFileSync(path.join(ROOT, "README.md"), STAGE_README);

const BASE = process.env.BASE ?? "http://127.0.0.1:4000";
// Match the 1920×1080 product frame's app panel exactly (no letterboxing, no crop).
const OUT_W = 1920;
const OUT_H = 1080;
const CAPTION_H = 156;
const APP_PAD_X = 48;
const APP_PAD_TOP = 28;
const APP_PANEL_W = OUT_W - APP_PAD_X * 2; // 1824
const APP_PANEL_H = OUT_H - APP_PAD_TOP - CAPTION_H - 20; // 876
const APP_W = APP_PANEL_W;
const APP_H = APP_PANEL_H;
const NODE_IDS = ["node-1", "node-2", "node-3"];
const containers = {};
const CAPTION_HOLD_MS = 3200;
const SYNTH_QUIET_MS = 4500;
const TARGET_VIDEO_MIN_S = 52;
const TARGET_VIDEO_MAX_S = 68;
const TARGET_VIDEO_S = 60;
const FPS = 30;
const FONT = "'Inter', 'SF Pro Text', 'Helvetica Neue', 'Noto Sans', 'Liberation Sans', Arial, sans-serif";
const BG = "#0a0c10";
const FG = "#f4f6f8";
const MUTED = "#9aa3ad";
const ACCENT = "#2dd4bf";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findFontDir() {
  const home = process.env.HOME || "";
  for (const dir of [
    "/usr/share/fonts/truetype/macos",
    "/usr/share/fonts/truetype/inter",
    "/Library/Fonts",
    `${home}/Library/Fonts`,
  ]) {
    if (fs.existsSync(path.join(dir, "Inter-Regular.ttf")) || fs.existsSync(path.join(dir, "Inter.ttc"))) return dir;
  }
  return null;
}

function fontFaceCss() {
  const dir = findFontDir();
  if (!dir) return "";
  const regular = fs.existsSync(path.join(dir, "Inter-Regular.ttf"))
    ? path.join(dir, "Inter-Regular.ttf")
    : path.join(dir, "Inter.ttc");
  const medium = fs.existsSync(path.join(dir, "Inter-Medium.ttf")) ? path.join(dir, "Inter-Medium.ttf") : regular;
  const semibold = fs.existsSync(path.join(dir, "Inter-SemiBold.ttf")) ? path.join(dir, "Inter-SemiBold.ttf") : regular;
  const bold = fs.existsSync(path.join(dir, "Inter-Bold.ttf")) ? path.join(dir, "Inter-Bold.ttf") : regular;
  const url = (p) => `url('${pathToFileURL(p).href}') format('truetype')`;
  return `
@font-face{font-family:'Inter';src:${url(regular)};font-weight:400;font-style:normal;}
@font-face{font-family:'Inter';src:${url(medium)};font-weight:500;font-style:normal;}
@font-face{font-family:'Inter';src:${url(semibold)};font-weight:600;font-style:normal;}
@font-face{font-family:'Inter';src:${url(bold)};font-weight:700;font-style:normal;}
`;
}

async function api(route, body) {
  const res = await fetch(new URL(route, BASE), {
    method: body ? "POST" : "GET",
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${route} returned ${res.status}`);
  return res.json();
}

function dockerExec(container, args, { timeout = 8000, ignore = false, env = [] } = {}) {
  try {
    const flags = env.flatMap((e) => ["-e", e]);
    return execFileSync("docker", ["exec", ...flags, container, ...args], {
      encoding: "utf8",
      timeout,
      stdio: ignore ? "ignore" : ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    if (ignore) return "";
    throw err;
  }
}

function dockerHasChrome(container) {
  try {
    dockerExec(container, ["pgrep", "-x", "chrome|chromium"]);
    return true;
  } catch {
    return false;
  }
}

function readNodeFile(container, file) {
  try {
    return dockerExec(container, ["cat", `/home/node/work/${file}`]);
  } catch {
    return "";
  }
}

function hasStats(container) {
  const m = readNodeFile(container, "stats.json").match(/\{[\s\S]*\}/);
  if (!m) return false;
  try {
    return Number(JSON.parse(m[0]).n) > 0;
  } catch {
    return false;
  }
}

async function pollUntil(fn, { timeout = 20000, every = 500, label = "condition" } = {}) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const result = await fn();
    if (result) return result;
    await sleep(every);
  }
  throw new Error(`Timed out waiting for ${label} (${timeout}ms)`);
}

function browserTitle(container) {
  try {
    const ids = dockerExec(container, ["xdotool", "search", "--onlyvisible", "--class", "chromium"], {
      env: ["DISPLAY=:1"],
    })
      .trim()
      .split(/\s+/);
    return dockerExec(container, ["xdotool", "getwindowname", ids.at(-1)], { env: ["DISPLAY=:1"] }).trim();
  } catch {
    return "";
  }
}

/** True once Bing has left the homepage for a results page or a clicked article. */
function browserShowingResults(container) {
  const title = browserTitle(container).replace(/\s+[-–—]\s+(Google Chrome for Testing|Chromium|Google Chrome)$/i, "").trim();
  if (!title) return false;
  // Homepage / empty states from agent-browse.mjs (Bing → type → results → click).
  if (/^(about:blank|Untitled|New Tab|Chromium)$/i.test(title)) return false;
  if (/^Bing$/i.test(title)) return false;
  if (/^Search - Microsoft Bing$/i.test(title)) return false;
  if (/^Microsoft Bing$/i.test(title)) return false;
  return true;
}

async function type(loc, text, delay = 14) {
  await loc.click();
  await loc.fill("");
  await loc.pressSequentially(text, { delay });
}

// ---- Timeline ---------------------------------------------------------------
let videoOriginMs = 0;
const now = () => Date.now() - videoOriginMs;
const speedMarks = []; // { tMs, wait }
const scenes = []; // caption events on the recording clock

function markWait(on) {
  speedMarks.push({ tMs: now(), wait: on });
}

async function waiting(fn) {
  markWait(true);
  try {
    return await fn();
  } finally {
    markWait(false);
  }
}

function scene(opts) {
  scenes.push({ tMs: now(), kind: "caption", ...opts });
}

const holdReadable = (ms = CAPTION_HOLD_MS) => sleep(ms);

async function shot(page, assetName) {
  if (VIDEO_ONLY) return;
  const dest = path.join(STAGE_ASSETS, assetName);
  await page.mouse.move(APP_W - 2, 2);
  await page.screenshot({ path: dest, type: "png" });
  console.log("SHOT", dest);
}

// ---- Orchestrator events ----------------------------------------------------
const tasks = [];
const streams = new Map();

function watchEvents(page) {
  page.on("websocket", (ws) => {
    if (!ws.url().endsWith("/stream")) return;
    ws.on("framereceived", ({ payload }) => {
      let ev;
      try {
        ev = JSON.parse(String(payload));
      } catch {
        return;
      }
      if (ev.type === "task_created") {
        tasks.push({ id: ev.task.id, target: ev.task.target, status: ev.task.status, nodes: {}, errors: [] });
      } else if (ev.type === "task_status") {
        const task = tasks.find((t) => t.id === ev.taskId);
        if (!task) return;
        if (ev.nodeId === "orchestrator") task.status = ev.status;
        else task.nodes[ev.nodeId] = ev.status;
      } else if (ev.type === "task_log" && ev.kind === "error") {
        tasks.find((t) => t.id === ev.taskId)?.errors.push(ev.line);
      } else if (ev.type === "agent_stream") {
        const prev = streams.get(ev.id);
        if (!prev || prev.text !== ev.text) streams.set(ev.id, { text: ev.text, changedAt: Date.now() });
      }
    });
  });
}

function assertHealthy(task) {
  if (task.status === "error" || task.status === "canceled") throw new Error(`Task ${task.id} ${task.status}`);
  if (task.errors.length) throw new Error(`Task ${task.id} failed: ${task.errors[0]}`);
}

async function nextTask(target, before) {
  return pollUntil(() => tasks.slice(before).find((t) => t.target === target), {
    timeout: 20000,
    label: `${target} task to start`,
  });
}

async function waitForNodesBusy(task, { timeout = 60000 } = {}) {
  await pollUntil(
    async () => {
      assertHealthy(task);
      const running = Object.values(task.nodes).filter((s) => s === "running").length;
      if (running < 2) return false;
      const nodes = await api("/api/nodes");
      return nodes.filter((n) => n.status === "busy").length >= 2;
    },
    { timeout, every: 300, label: "nodes working" },
  );
}

const PLACEHOLDERS = [
  "Collecting each machine's output to assemble the final answer.",
  "Each machine kept its raw shard and only reported sufficient statistics:",
];

async function waitForBriefing(task, { timeout = 300000, label = "briefing" } = {}) {
  await pollUntil(
    () => {
      assertHealthy(task);
      if (task.status !== "done") return false;
      const s = streams.get(`${task.id}-synth`);
      if (!s || !s.text.trim()) return false;
      if (PLACEHOLDERS.some((p) => s.text.includes(p))) return false;
      return Date.now() - s.changedAt >= SYNTH_QUIET_MS;
    },
    { timeout, every: 500, label },
  );
}

// ---- Frame HTML -------------------------------------------------------------
function esc(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function titleCardHtml({ brand = "True Agentic OS", line }) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  ${fontFaceCss()}
  html,body{margin:0;width:${OUT_W}px;height:${OUT_H}px;background:${BG};color:${FG};
    font-family:${FONT};display:flex;align-items:center;justify-content:center;}
  .wrap{max-width:1180px;padding:48px;text-align:center;}
  .brand{font-size:18px;font-weight:600;letter-spacing:.18em;text-transform:uppercase;color:${ACCENT};margin:0 0 28px;}
  .line{font-size:46px;font-weight:600;letter-spacing:-.03em;line-height:1.2;margin:0;color:${FG};}
  </style></head><body><div class="wrap">
    <p class="brand">${esc(brand)}</p>
    <p class="line">${esc(line)}</p>
  </div></body></html>`;
}

function captionBandHtml({ step, title, body }) {
  const stepLabel = step ? `Step ${step}` : "";
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  ${fontFaceCss()}
  html,body{margin:0;width:${OUT_W}px;height:${OUT_H}px;background:transparent;}
  .band{position:absolute;left:0;right:0;bottom:0;height:${CAPTION_H}px;background:${BG};
    display:flex;align-items:center;justify-content:center;padding:0 ${APP_PAD_X}px;box-sizing:border-box;}
  .inner{width:100%;max-width:1700px;}
  .step{font-family:${FONT};font-size:15px;font-weight:600;letter-spacing:.14em;text-transform:uppercase;
    color:${ACCENT};margin:0 0 8px;}
  .title{font-family:${FONT};font-size:40px;font-weight:600;letter-spacing:-.025em;line-height:1.15;
    color:${FG};margin:0;}
  .body{font-family:${FONT};font-size:22px;font-weight:450;line-height:1.35;color:${MUTED};margin:8px 0 0;}
  </style></head><body>
  <div class="band"><div class="inner">
    ${step ? `<p class="step">${esc(stepLabel)}</p>` : ""}
    <p class="title">${esc(title)}</p>
    ${body ? `<p class="body">${esc(body)}</p>` : ""}
  </div></div>
  </body></html>`;
}

async function renderHtmlPng(browser, html, outPath, { omitBackground = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: OUT_W, height: OUT_H }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  await page.setContent(html, { waitUntil: "load" });
  await page.evaluate(async () => {
    if (document.fonts?.ready) await document.fonts.ready;
  });
  await page.screenshot({ path: outPath, type: "png", omitBackground });
  await ctx.close();
}

function probeDuration(file) {
  return Number(
    execFileSync(
      "ffprobe",
      ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", file],
      { encoding: "utf8" },
    ).trim(),
  );
}

function buildSpeedSegments(durationMs, marks) {
  const pts = [{ tMs: 0, wait: false }, ...marks];
  const segs = [];
  for (let i = 0; i < pts.length; i++) {
    const start = pts[i].tMs / 1000;
    const end = (i + 1 < pts.length ? pts[i + 1].tMs : durationMs) / 1000;
    if (end - start < 0.05) continue;
    segs.push({ start, end, wait: pts[i].wait, speed: 1 });
  }
  const len = (list) => list.reduce((a, s) => a + (s.end - s.start), 0);
  const holds = segs.filter((s) => !s.wait);
  const waits = segs.filter((s) => s.wait);
  const holdLen = len(holds);
  const waitLen = len(waits);
  const liveBudget = TARGET_VIDEO_S - 8;
  const maxHold = liveBudget - 10;
  if (holdLen > maxHold) for (const s of holds) s.speed = holdLen / maxHold;
  const holdOut = Math.min(holdLen, maxHold);
  const budget = Math.max(liveBudget - holdOut, 8);
  const waitSpeed = waitLen > budget ? waitLen / budget : 1;
  for (const s of waits) s.speed = waitSpeed;
  return segs;
}

function toOutputTime(segs, tMs) {
  const t = tMs / 1000;
  let out = 0;
  for (const s of segs) {
    if (t < s.end) return out + Math.max(0, t - s.start) / s.speed;
    out += (s.end - s.start) / s.speed;
  }
  return out;
}

function defaultTitleCard() {
  return {
    brand: "True Agentic OS",
    line: "One AI orchestrator runs agents on several computers at once — and you watch every screen.",
    holdSec: 4.0,
  };
}

function defaultClosingCard() {
  return {
    brand: "True Agentic OS",
    line: "Work stays with the machine that has the data. You can see what every agent is doing.",
    holdSec: 4.0,
  };
}

function writeTimelineJson(durationMs, segs, titleCard, closingCard, sceneList) {
  const payload = {
    version: 3,
    recordedAt: new Date().toISOString(),
    appSize: { width: APP_W, height: APP_H },
    outputSize: { width: OUT_W, height: OUT_H },
    captionBandPx: CAPTION_H,
    appPad: { x: APP_PAD_X, top: APP_PAD_TOP },
    targetSeconds: TARGET_VIDEO_S,
    rawDurationMs: durationMs,
    speedSegments: segs,
    speedMarks: speedMarks,
    titleCard,
    closingCard,
    scenes: sceneList.map((s) => ({
      kind: s.kind,
      step: s.step,
      title: s.title,
      body: s.body,
      tMs: s.tMs,
      outSec: toOutputTime(segs, s.tMs),
    })),
  };
  const dest = path.join(STAGING, "timeline.json");
  fs.writeFileSync(dest, JSON.stringify(payload, null, 2));
  fs.copyFileSync(dest, path.join(REC, `portfolio-timeline-${STAMP}.json`));
  fs.copyFileSync(dest, path.join(REC, "portfolio-timeline-latest.json"));
  return payload;
}

async function composeVideo(browser, rawWebm, { durationMs, marks, sceneList, titleCard, closingCard, persistTimeline = true }) {
  const segs = buildSpeedSegments(durationMs, marks);
  titleCard = titleCard || defaultTitleCard();
  closingCard = closingCard || defaultClosingCard();

  const titlePng = path.join(STAGE_FRAMES, "title.png");
  const closingPng = path.join(STAGE_FRAMES, "closing.png");
  await renderHtmlPng(browser, titleCardHtml(titleCard), titlePng);
  await renderHtmlPng(browser, titleCardHtml(closingCard), closingPng);

  const captionScenes = sceneList.filter((s) => s.kind === "caption");
  for (const [i, s] of captionScenes.entries()) {
    s.png = path.join(STAGE_FRAMES, `caption-${String(i).padStart(2, "0")}.png`);
    await renderHtmlPng(browser, captionBandHtml({ step: s.step, title: s.title, body: s.body }), s.png, {
      omitBackground: true,
    });
  }

  if (persistTimeline) writeTimelineJson(durationMs, segs, titleCard, closingCard, sceneList);

  // 1) Speed-compress the raw app recording.
  const sped = path.join(STAGING, "app-sped.mp4");
  {
    const parts = [`[0:v]split=${segs.length}${segs.map((_, i) => `[s${i}]`).join("")}`];
    segs.forEach((s, i) => {
      parts.push(
        `[s${i}]trim=${s.start.toFixed(3)}:${s.end.toFixed(3)},setpts=(PTS-STARTPTS)/${s.speed.toFixed(4)}[v${i}]`,
      );
    });
    parts.push(
      `${segs.map((_, i) => `[v${i}]`).join("")}concat=n=${segs.length}:v=1:a=0,fps=${FPS},format=yuv420p[outv]`,
    );
    execFileSync(
      "ffmpeg",
      [
        "-y",
        "-loglevel",
        "error",
        "-i",
        rawWebm,
        "-filter_complex",
        parts.join(";"),
        "-map",
        "[outv]",
        "-r",
        String(FPS),
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        sped,
      ],
      { stdio: "inherit" },
    );
  }

  // 2) Place the app into the 1920×1080 frame (same aspect as the panel — no stretch).
  const framed = path.join(STAGING, "app-framed.mp4");
  {
    const liveDur = probeDuration(sped);
    const filter =
      `color=c=${BG}:s=${OUT_W}x${OUT_H}:d=${liveDur.toFixed(3)}:r=${FPS}[bg];` +
      `[0:v]scale=${APP_PANEL_W}:${APP_PANEL_H}:force_original_aspect_ratio=decrease,` +
      `pad=${APP_PANEL_W}:${APP_PANEL_H}:(ow-iw)/2:(oh-ih)/2,setsar=1[app];` +
      `[bg][app]overlay=${APP_PAD_X}:${APP_PAD_TOP}:shortest=1,format=yuv420p[outv]`;
    execFileSync(
      "ffmpeg",
      [
        "-y",
        "-loglevel",
        "error",
        "-i",
        sped,
        "-filter_complex",
        filter,
        "-map",
        "[outv]",
        "-r",
        String(FPS),
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        framed,
      ],
      { stdio: "inherit" },
    );
  }

  // 3) Overlay caption bands with short fades (below the app panel only).
  const captioned = path.join(STAGING, "app-captioned.mp4");
  {
    const liveDur = probeDuration(framed);
    const parts = [];
    const inputs = ["-i", framed];
    let last = "0:v";
    captionScenes.forEach((s, i) => {
      const from = toOutputTime(segs, s.tMs);
      const next = captionScenes[i + 1];
      const to = next ? toOutputTime(segs, next.tMs) : liveDur;
      const hold = Math.max(0.8, to - from);
      const fadeIn = 0.35;
      const fadeOut = 0.28;
      const fadeOutStart = Math.max(0, hold - fadeOut);
      inputs.push("-loop", "1", "-t", hold.toFixed(3), "-i", s.png);
      const idx = i + 1;
      parts.push(
        `[${idx}:v]fps=${FPS},format=rgba,` +
          `fade=t=in:st=0:d=${fadeIn}:alpha=1,` +
          `fade=t=out:st=${fadeOutStart.toFixed(3)}:d=${fadeOut}:alpha=1,` +
          `setpts=PTS-STARTPTS+${from.toFixed(3)}/TB[c${i}]`,
      );
      const out = `o${i}`;
      parts.push(`[${last}][c${i}]overlay=0:0:eof_action=pass[${out}]`);
      last = out;
    });
    parts.push(`[${last}]format=yuv420p[outv]`);
    execFileSync(
      "ffmpeg",
      [
        "-y",
        "-loglevel",
        "error",
        ...inputs,
        "-filter_complex",
        parts.join(";"),
        "-map",
        "[outv]",
        "-r",
        String(FPS),
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-t",
        String(liveDur),
        captioned,
      ],
      { stdio: "inherit" },
    );
  }

  // 4) Title + live + closing.
  const outMp4 = path.join(STAGE_MEDIA, "demo-short.mp4");
  {
    const filter =
      `[0:v]fps=${FPS},setpts=PTS-STARTPTS,format=yuv420p[title];` +
      `[1:v]fps=${FPS},setpts=PTS-STARTPTS,format=yuv420p[live];` +
      `[2:v]fps=${FPS},setpts=PTS-STARTPTS,format=yuv420p[closing];` +
      `[title][live][closing]concat=n=3:v=1:a=0,format=yuv420p[outv]`;
    execFileSync(
      "ffmpeg",
      [
        "-y",
        "-loglevel",
        "error",
        "-loop",
        "1",
        "-t",
        String(titleCard.holdSec),
        "-i",
        titlePng,
        "-i",
        captioned,
        "-loop",
        "1",
        "-t",
        String(closingCard.holdSec),
        "-i",
        closingPng,
        "-filter_complex",
        filter,
        "-map",
        "[outv]",
        "-r",
        String(FPS),
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        outMp4,
      ],
      { stdio: "inherit" },
    );
  }

  const duration = probeDuration(outMp4);
  console.log("VIDEO duration(s):", duration.toFixed(1));
  if (!(duration >= TARGET_VIDEO_MIN_S - 1 && duration <= TARGET_VIDEO_MAX_S + 2)) {
    throw new Error(`Video length ${duration.toFixed(1)}s is outside ${TARGET_VIDEO_MIN_S}-${TARGET_VIDEO_MAX_S}s`);
  }
  return { duration, outMp4 };
}

// ---- Publishing -------------------------------------------------------------
function wireReadmeShot(md, marker, relativeAsset, alt) {
  const start = `<!-- PORTFOLIO_SHOT_${marker} -->`;
  const end = `<!-- /PORTFOLIO_SHOT_${marker} -->`;
  const img = `\n  <img src="${relativeAsset}" alt="${alt}" width="100%" />\n`;
  if (!md.includes(start) || !md.includes(end)) throw new Error(`README marker missing: ${marker}`);
  return md.replace(new RegExp(`${start}[\\s\\S]*?${end}`), `${start}${img}${end}`);
}

function labelDemoLink(md, duration) {
  const re = /(<a href="docs\/media\/demo-short\.mp4">)[^<]*(<\/a>)/;
  if (!re.test(md)) throw new Error("README demo link missing");
  const seconds = Math.round(duration / 5) * 5;
  return md.replace(re, `$1Watch the ~${seconds}-second demo$2`);
}

function publishStaging(stageMp4, rawWebm) {
  fs.mkdirSync(MEDIA, { recursive: true });
  fs.copyFileSync(stageMp4, path.join(MEDIA, "demo-short.mp4"));
  if (rawWebm && fs.existsSync(rawWebm)) {
    const rawKeep = path.join(REC, `portfolio-raw-${STAMP}.webm`);
    fs.copyFileSync(rawWebm, rawKeep);
    fs.copyFileSync(rawWebm, path.join(REC, "portfolio-raw-latest.webm"));
    console.log("Kept raw capture at", rawKeep);
  }
  if (!VIDEO_ONLY && !RESTYLE) {
    fs.mkdirSync(ASSETS, { recursive: true });
    for (const name of fs.readdirSync(STAGE_ASSETS)) {
      fs.copyFileSync(path.join(STAGE_ASSETS, name), path.join(ASSETS, name));
    }
  }
  fs.copyFileSync(STAGE_README, path.join(ROOT, "README.md"));
  console.log(
    VIDEO_ONLY || RESTYLE
      ? "Published → docs/media/demo-short.mp4 + README demo label (assets untouched)"
      : "Published → docs/assets, docs/media/demo-short.mp4, README.md",
  );
}

async function restyleFromLatest() {
  const raw = path.join(REC, "portfolio-raw-latest.webm");
  const timelinePath = path.join(REC, "portfolio-timeline-latest.json");
  if (!fs.existsSync(raw)) throw new Error(`Missing ${raw}`);
  if (!fs.existsSync(timelinePath)) throw new Error(`Missing ${timelinePath}`);
  const timeline = JSON.parse(fs.readFileSync(timelinePath, "utf8"));
  const browser = await chromium.launch();
  try {
    const { duration, outMp4 } = await composeVideo(browser, raw, {
      durationMs: timeline.rawDurationMs,
      marks: timeline.speedMarks || [],
      sceneList: (timeline.scenes || []).map((s) => ({ ...s, kind: s.kind || "caption" })),
      titleCard: timeline.titleCard || defaultTitleCard(),
      closingCard: timeline.closingCard || defaultClosingCard(),
      persistTimeline: false,
    });
    let md = fs.readFileSync(STAGE_README, "utf8");
    md = labelDemoLink(md, duration);
    fs.writeFileSync(STAGE_README, md);
    publishStaging(outMp4, null);
  } finally {
    await browser.close();
  }
}

// ---- RESTYLE path -----------------------------------------------------------
if (RESTYLE) {
  await restyleFromLatest();
  process.exit(0);
}

// ---- Recording --------------------------------------------------------------
if ((await api("/api/nodes")).length) {
  throw new Error("The fleet is already connected. Restart the orchestrator so the recording starts on the Connect screen.");
}
await api("/api/settings", { lang: "en" });

let exitCode = 0;
const browser = await chromium.launch();
const ctx = await browser.newContext({
  viewport: { width: APP_W, height: APP_H },
  recordVideo: { dir: STAGING, size: { width: APP_W, height: APP_H } },
});
const page = await ctx.newPage();
const video = page.video();
videoOriginMs = Date.now();
watchEvents(page);

try {
  await page.goto(BASE);

  // Step 1 — Connect
  const connectBtn = page.locator('[data-testid="connect-btn"]');
  await connectBtn.waitFor({ timeout: 30000 });
  await pollUntil(() => connectBtn.isEnabled(), { timeout: 15000, label: "discoverable machines" });
  scene({
    step: 1,
    title: "Connect the computers",
    body: "Choose which machines join the workspace.",
  });
  await holdReadable();
  await shot(page, "feature-connect.png");

  await waiting(async () => {
    await connectBtn.click();
    await page.locator('[data-testid="node-select"]').first().waitFor({ timeout: 60000 });
    await page.locator('[data-testid="vnc-node-1"]').waitFor({ timeout: 90000 });
    await page.locator('[data-testid="vnc-node-2"]').waitFor({ timeout: 90000 });
    await page.locator('[data-testid="vnc-node-3"]').waitFor({ timeout: 90000 });
    await sleep(2800);
  });
  for (const n of await api("/api/nodes")) containers[n.id] = n.container;
  const stale = [
    ["node-1", "answer.md"],
    ["node-2", "findings.md"],
    ["node-3", "analysis.md"],
  ].filter(([id, f]) => readNodeFile(containers[id], f).trim());
  if (stale.length) {
    throw new Error("Workspaces hold output from an earlier run. Run: make fleet-down && make fleet-up");
  }

  // Step 2 — Live fleet
  scene({
    step: 2,
    title: "See every screen live",
    body: "Each computer holds different data — notes, web access, or numbers.",
  });
  await holdReadable(3600);
  await shot(page, "hero.png");

  if (!VIDEO_ONLY) {
    await page.locator('[aria-label="Open node-1 remote desktop"]').click({ timeout: 10000 });
    await waiting(() => sleep(1200));
    await shot(page, "feature-desktop.png");
    await page.keyboard.press("Escape");
    await sleep(300);
    await page.click('[data-testid="nav-customize"]');
    await sleep(600);
    await shot(page, "feature-harness.png");
  }

  // Step 3 — Plan the job (say what is being asked)
  await page.click('[data-testid="nav-automations"]');
  await page.locator('[data-testid="run-pipeline"]').waitFor({ timeout: 10000 });
  scene({
    step: 3,
    title: "Ask for one briefing",
    body: "Internal status, Q3 numbers, and AI-agent market news — split across three computers.",
  });
  await holdReadable(3800);
  await shot(page, "feature-canvas.png");

  // Step 4 — Everyone works
  const beforePipeline = tasks.length;
  await page.click('[data-testid="run-pipeline"]');
  const pipeline = await nextTask("pipeline", beforePipeline);
  await waitForNodesBusy(pipeline, { timeout: 30000 });
  scene({
    step: 4,
    title: "Everyone works together",
    body: "The orchestrator starts the job. All three machines run at once.",
  });
  await holdReadable(2800);
  await shot(page, "feature-running.png");

  // Step 5 — Real browser with results (not the Bing homepage)
  await waiting(() =>
    pollUntil(
      () => {
        assertHealthy(pipeline);
        if (readNodeFile(containers["node-2"], "findings.md").trim()) {
          throw new Error("The browser finished before a results page loaded on node-2");
        }
        return dockerHasChrome(containers["node-2"]) && browserShowingResults(containers["node-2"]);
      },
      { timeout: 120000, every: 300, label: "search results on node-2" },
    ),
  );
  await page.locator('[aria-label="Open node-2 remote desktop"]').click({ timeout: 10000 });
  scene({
    step: 5,
    title: "One machine browses the web",
    body: "A real browser opens on that computer — you can see the results.",
  });
  await sleep(1500);
  if (!browserShowingResults(containers["node-2"])) {
    throw new Error("Browser left the results page before the screenshot");
  }
  await shot(page, "feature-browser.png");
  // Stay on the results until the browser is about to close.
  const shownAt = Date.now();
  while (Date.now() - shownAt < 5000 && !readNodeFile(containers["node-2"], "findings.md").trim()) await sleep(200);
  await page.keyboard.press("Escape");
  await sleep(500);

  // Caption that matches the fleet view while the briefing is still cooking.
  scene({
    step: 5,
    title: "The other machines keep working",
    body: "One searches files, one runs the numbers, while the browser finishes.",
  });
  await holdReadable(2500);

  // Step 6 — One briefing
  await waiting(() => waitForBriefing(pipeline));
  for (const [id, f] of [
    ["node-1", "answer.md"],
    ["node-2", "findings.md"],
    ["node-3", "analysis.md"],
  ]) {
    if (!readNodeFile(containers[id], f).trim()) throw new Error(`${id} never wrote ${f}`);
  }
  if (readNodeFile(containers["node-2"], "findings.md").includes("No results extracted from the page.")) {
    throw new Error("The browser on node-2 found no search results");
  }
  scene({
    step: 6,
    title: "One clear answer",
    body: "The orchestrator turns every machine’s work into a single briefing.",
  });
  await holdReadable(3800);
  await shot(page, "feature-synthesis.png");

  // Step 7 — Second example: split a dataset
  scene({
    step: 7,
    title: "Another example: share a dataset",
    body: "Each machine works on its own piece, then the results come back together.",
  });
  await page.locator('[data-testid="node-select"]').first().selectOption("train");
  await type(
    page.locator('[data-testid="composer-input"]').first(),
    "Shard the local dataset across the fleet and fit a model.",
  );
  const beforeTrain = tasks.length;
  await page.locator('[data-testid="send-btn"]').first().click();
  const train = await nextTask("train", beforeTrain);
  await waitForNodesBusy(train, { timeout: 30000 });
  await holdReadable(2200);
  await shot(page, "feature-training.png");

  await waiting(async () => {
    await waitForBriefing(train, { timeout: 240000, label: "training briefing" });
    const missing = NODE_IDS.filter((id) => !hasStats(containers[id]));
    if (missing.length) throw new Error(`No stats.json from ${missing.join(", ")}`);
  });
  scene({
    step: 7,
    title: "The pieces add up",
    body: "The orchestrator combines every machine’s numbers into one model.",
  });
  await holdReadable(2800);
} catch (err) {
  console.error("PORTFOLIO DEMO ERROR:", err?.message ?? err);
  exitCode = 1;
}

const endedMs = now();
await ctx.close();
const webm = path.join(STAGING, "demo-portfolio.webm");
fs.renameSync(await video.path(), webm);

if (exitCode !== 0) {
  await browser.close();
  console.error("Staging left at", STAGING, "(docs/ not modified)");
  process.exit(exitCode);
}

try {
  const { duration, outMp4 } = await composeVideo(browser, webm, {
    durationMs: endedMs,
    marks: speedMarks,
    sceneList: scenes,
    titleCard: defaultTitleCard(),
    closingCard: defaultClosingCard(),
    persistTimeline: true,
  });
  await browser.close();

  let md = fs.readFileSync(STAGE_README, "utf8");
  if (!VIDEO_ONLY) {
    for (const name of [
      "hero",
      "feature-connect",
      "feature-desktop",
      "feature-harness",
      "feature-canvas",
      "feature-running",
      "feature-browser",
      "feature-synthesis",
      "feature-training",
    ]) {
      if (!fs.existsSync(path.join(STAGE_ASSETS, `${name}.png`))) throw new Error(`missing staged ${name}.png`);
    }
    md = wireReadmeShot(
      md,
      "BROWSER",
      "docs/assets/feature-browser.png",
      "node-2 remote desktop with headed Chromium open for live web research",
    );
    md = wireReadmeShot(
      md,
      "TRAINING",
      "docs/assets/feature-training.png",
      "Train mode: nodes computing on their own piece of the dataset while the orchestrator narrates",
    );
  }
  md = labelDemoLink(md, duration);
  fs.writeFileSync(STAGE_README, md);
  publishStaging(outMp4, webm);
} catch (err) {
  await browser.close().catch(() => {});
  console.error("Publish failed; docs/ left unchanged:", err?.message ?? err);
  console.error("Staging left at", STAGING);
  process.exit(1);
}
