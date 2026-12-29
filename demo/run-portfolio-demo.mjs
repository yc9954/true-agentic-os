// English demo recording (TAO_LANG=en) → 1920×1080 product-demo video.
//
// Story (~60s): title card → connect → live fleet → plan a job → machines work
// → real browser with results → one briefing → split a dataset → closing card.
//
// The app is recorded alone. Captions live in a band *outside* the app frame so
// they never cover the UI. A JSON timeline + the raw uncaptioned capture stay in
// recordings/ so captions can be restyled later without re-recording.
//
// VIDEO_ONLY=1   replace only docs/media/demo-short.mp4 + the README demo label
//                (leave docs/assets alone)
//
// Prerequisites: make fleet-down && make fleet-up, make orchestrator, Claude
// credentials, Playwright Chromium, ffmpeg. Prefer: make portfolio-demo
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

for (const dir of [STAGE_ASSETS, STAGE_MEDIA, STAGE_FRAMES, REC]) fs.mkdirSync(dir, { recursive: true });
fs.copyFileSync(path.join(ROOT, "README.md"), STAGE_README);

const BASE = process.env.BASE ?? "http://127.0.0.1:4000";
const APP_W = 1600;
const APP_H = 1000;
const OUT_W = 1920;
const OUT_H = 1080;
const CAPTION_H = 168;
const APP_PAD_X = 80;
const APP_PAD_TOP = 40;
const APP_PANEL_W = OUT_W - APP_PAD_X * 2; // 1760
const APP_PANEL_H = OUT_H - APP_PAD_TOP - CAPTION_H - 28; // ~844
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

function findFontDir() {
  const home = process.env.HOME || "";
  const candidates = [
    "/usr/share/fonts/truetype/macos",
    "/usr/share/fonts/truetype/inter",
    "/Library/Fonts",
    `${home}/Library/Fonts`,
  ];
  for (const dir of candidates) {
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

function browserLoaded(container) {
  const title = browserTitle(container);
  return Boolean(title) && !/^(about:blank|Untitled|New Tab|Chromium)$/i.test(title);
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
const scenes = []; // caption / card / focus events on the *recording* clock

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
  scenes.push({ tMs: now(), ...opts });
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

// ---- Frame HTML (title / closing / caption band) ----------------------------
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
  .inner{width:100%;max-width:1600px;}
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
  const ctx = await browser.newContext({
    viewport: { width: OUT_W, height: OUT_H },
    deviceScaleFactor: 1,
  });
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

function buildSpeedSegments(durationMs) {
  const pts = [{ tMs: 0, wait: false }, ...speedMarks];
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
  // Leave room for title (~4s) + closing (~4s) around the live footage.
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

function writeTimelineJson(durationMs, segs, titleCard, closingCard) {
  const payload = {
    version: 2,
    recordedAt: new Date().toISOString(),
    appSize: { width: APP_W, height: APP_H },
    outputSize: { width: OUT_W, height: OUT_H },
    captionBandPx: CAPTION_H,
    targetSeconds: TARGET_VIDEO_S,
    rawDurationMs: durationMs,
    speedSegments: segs,
    titleCard,
    closingCard,
    scenes: scenes.map((s) => ({
      ...s,
      outSec: toOutputTime(segs, s.tMs),
    })),
  };
  const dest = path.join(STAGING, "timeline.json");
  fs.writeFileSync(dest, JSON.stringify(payload, null, 2));
  // Durable copy under recordings/ for restyling without a re-record.
  fs.copyFileSync(dest, path.join(REC, `portfolio-timeline-${STAMP}.json`));
  fs.copyFileSync(dest, path.join(REC, "portfolio-timeline-latest.json"));
  return payload;
}

async function composeVideo(browser, rawWebm, durationMs) {
  const segs = buildSpeedSegments(durationMs);
  const titleCard = {
    brand: "True Agentic OS",
    line: "One AI director runs agents on several computers at once — and you watch every screen.",
    holdSec: 4.0,
  };
  const closingCard = {
    brand: "True Agentic OS",
    line: "Work stays with the machine that has the data. You can see what every agent is doing.",
    holdSec: 4.0,
  };

  const titlePng = path.join(STAGE_FRAMES, "title.png");
  const closingPng = path.join(STAGE_FRAMES, "closing.png");
  await renderHtmlPng(browser, titleCardHtml(titleCard), titlePng);
  await renderHtmlPng(browser, titleCardHtml(closingCard), closingPng);

  // Caption overlays: full-frame transparent PNGs with only the bottom band drawn.
  const captionScenes = scenes.filter((s) => s.kind === "caption");
  for (const [i, s] of captionScenes.entries()) {
    s.png = path.join(STAGE_FRAMES, `caption-${String(i).padStart(2, "0")}.png`);
    await renderHtmlPng(
      browser,
      captionBandHtml({ step: s.step, title: s.title, body: s.body }),
      s.png,
      { omitBackground: true },
    );
  }

  const timeline = writeTimelineJson(durationMs, segs, titleCard, closingCard);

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
      ["-y", "-loglevel", "error", "-i", rawWebm, "-filter_complex", parts.join(";"), "-map", "[outv]", "-r", String(FPS), "-c:v", "libx264", "-pix_fmt", "yuv420p", sped],
      { stdio: "inherit" },
    );
  }

  // 2) Place the app into the 1920×1080 product frame, with optional soft zooms.
  const framed = path.join(STAGING, "app-framed.mp4");
  {
    const focusScenes = scenes.filter((s) => s.focus);
    // Default: fit entire app into the panel.
    const fit =
      `scale=${APP_PANEL_W}:${APP_PANEL_H}:force_original_aspect_ratio=decrease,` +
      `pad=${APP_PANEL_W}:${APP_PANEL_H}:(ow-iw)/2:(oh-ih)/2,setsar=1`;

    // Build a chain that, for each focus window, gently crops toward the region.
    // Focus coords are in app pixels (APP_W × APP_H).
    let filter = `[0:v]${fit}[base]`;
    let last = "base";
    focusScenes.forEach((s, i) => {
      const from = toOutputTime(segs, s.tMs);
      const nextCap = captionScenes.find((c) => c.tMs > s.tMs);
      const to = nextCap ? toOutputTime(segs, nextCap.tMs) : probeDuration(sped);
      const f = s.focus;
      const zoom = s.zoom ?? 1.22;
      const cropW = Math.min(APP_W, Math.round(APP_W / zoom));
      const cropH = Math.min(APP_H, Math.round(APP_H / zoom));
      const cx = Math.round(f.x + f.w / 2);
      const cy = Math.round(f.y + f.h / 2);
      const x = Math.max(0, Math.min(APP_W - cropW, cx - cropW / 2));
      const y = Math.max(0, Math.min(APP_H - cropH, cy - cropH / 2));
      const lab = `z${i}`;
      filter +=
        `;[0:v]crop=${cropW}:${cropH}:${x}:${y},` +
        `scale=${APP_PANEL_W}:${APP_PANEL_H},setsar=1[${lab}]`;
      const out = `m${i}`;
      filter +=
        `;[${last}][${lab}]overlay=0:0:enable='gte(t,${from.toFixed(3)})*lt(t,${to.toFixed(3)})'[${out}]`;
      last = out;
    });

    const bg = `color=c=${BG}:s=${OUT_W}x${OUT_H}:d=${probeDuration(sped).toFixed(3)}:r=${FPS}[bg]`;
    const ox = APP_PAD_X;
    const oy = APP_PAD_TOP;
    filter = `${bg};${filter};[bg][${last}]overlay=${ox}:${oy}:shortest=1,format=yuv420p[outv]`;

    execFileSync(
      "ffmpeg",
      ["-y", "-loglevel", "error", "-i", sped, "-filter_complex", filter, "-map", "[outv]", "-r", String(FPS), "-c:v", "libx264", "-pix_fmt", "yuv420p", framed],
      { stdio: "inherit" },
    );
  }

  // 3) Overlay caption bands with short fades; they never cover the app panel.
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
      ["-y", "-loglevel", "error", ...inputs, "-filter_complex", parts.join(";"), "-map", "[outv]", "-r", String(FPS), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-t", String(liveDur), captioned],
      { stdio: "inherit" },
    );
  }

  // 4) Title card + live footage + closing card.
  const outMp4 = path.join(STAGE_MEDIA, "demo-short.mp4");
  {
    const liveDur = probeDuration(captioned);
    const filter =
      `[0:v]loop=loop=-1:size=1:start=0,trim=duration=${titleCard.holdSec},` +
      `fps=${FPS},setpts=PTS-STARTPTS,format=yuv420p[title];` +
      `[1:v]fps=${FPS},setpts=PTS-STARTPTS,format=yuv420p[live];` +
      `[2:v]loop=loop=-1:size=1:start=0,trim=duration=${closingCard.holdSec},` +
      `fps=${FPS},setpts=PTS-STARTPTS,format=yuv420p[closing];` +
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
    void liveDur;
  }

  const duration = probeDuration(outMp4);
  console.log("VIDEO duration(s):", duration.toFixed(1));
  if (!(duration >= TARGET_VIDEO_MIN_S - 1 && duration <= TARGET_VIDEO_MAX_S + 2)) {
    throw new Error(`Video length ${duration.toFixed(1)}s is outside ${TARGET_VIDEO_MIN_S}-${TARGET_VIDEO_MAX_S}s`);
  }
  return { duration, timeline, outMp4 };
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
  // Keep raw capture + timeline under recordings/ for later restyling.
  const rawKeep = path.join(REC, `portfolio-raw-${STAMP}.webm`);
  fs.copyFileSync(rawWebm, rawKeep);
  fs.copyFileSync(rawWebm, path.join(REC, "portfolio-raw-latest.webm"));
  console.log("Kept raw capture at", rawKeep);

  if (!VIDEO_ONLY) {
    fs.mkdirSync(ASSETS, { recursive: true });
    for (const name of fs.readdirSync(STAGE_ASSETS)) {
      fs.copyFileSync(path.join(STAGE_ASSETS, name), path.join(ASSETS, name));
    }
  }
  fs.copyFileSync(STAGE_README, path.join(ROOT, "README.md"));
  console.log(
    VIDEO_ONLY
      ? "Published staging → docs/media/demo-short.mp4 + README demo label (assets untouched)"
      : "Published staging → docs/assets, docs/media/demo-short.mp4, README.md",
  );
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
    kind: "caption",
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
    kind: "caption",
    step: 2,
    title: "See every screen live",
    body: "Each computer is a real desktop with its own agent.",
  });
  await holdReadable(3600);
  await shot(page, "hero.png");

  // Optional stills (not narrated): one desktop + customize, taken quickly.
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

  // Step 3 — Plan the job
  await page.click('[data-testid="nav-automations"]');
  await page.locator('[data-testid="run-pipeline"]').waitFor({ timeout: 10000 });
  scene({
    kind: "caption",
    step: 3,
    title: "Plan the job",
    body: "Research, notes, and numbers — each on the right machine.",
  });
  await holdReadable();
  await shot(page, "feature-canvas.png");

  // Step 4 — Everyone works
  const beforePipeline = tasks.length;
  await page.click('[data-testid="run-pipeline"]');
  const pipeline = await nextTask("pipeline", beforePipeline);
  await waitForNodesBusy(pipeline, { timeout: 30000 });
  scene({
    kind: "caption",
    step: 4,
    title: "Everyone works together",
    body: "The director starts the job. All three machines run at once.",
  });
  await holdReadable(2800);
  await shot(page, "feature-running.png");

  // Step 5 — Real browser with results
  await waiting(() =>
    pollUntil(
      () => {
        assertHealthy(pipeline);
        if (readNodeFile(containers["node-2"], "findings.md").trim()) {
          throw new Error("The browser finished before a page loaded on node-2");
        }
        return dockerHasChrome(containers["node-2"]) && browserLoaded(containers["node-2"]);
      },
      { timeout: 120000, every: 300, label: "a loaded browser page on node-2" },
    ),
  );
  await page.locator('[aria-label="Open node-2 remote desktop"]').click({ timeout: 10000 });
  scene({
    kind: "caption",
    step: 5,
    title: "One machine browses the web",
    body: "A real browser opens on that computer — you can see the page.",
  });
  await sleep(2200);
  if (!browserLoaded(containers["node-2"])) throw new Error("Browser closed before the screenshot");
  await shot(page, "feature-browser.png");
  await holdReadable(1800);
  await page.keyboard.press("Escape");
  await sleep(400);

  // Step 6 — One briefing (gentle zoom toward the chat)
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
    kind: "caption",
    step: 6,
    title: "One clear answer",
    body: "The director turns every machine’s work into a single briefing.",
    focus: { x: 1180, y: 36, w: 400, h: 920 },
    zoom: 1.2,
  });
  await holdReadable(3800);
  await shot(page, "feature-synthesis.png");

  // Step 7 — Split a dataset
  scene({
    kind: "caption",
    step: 7,
    title: "Share a dataset across the fleet",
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
  // Brief beat on the finished training briefing before the closing card.
  scene({
    kind: "caption",
    step: 7,
    title: "The pieces add up",
    body: "The director combines every machine’s numbers into one model.",
    focus: { x: 1180, y: 36, w: 400, h: 920 },
    zoom: 1.18,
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
  const { duration, outMp4 } = await composeVideo(browser, webm, endedMs);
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
