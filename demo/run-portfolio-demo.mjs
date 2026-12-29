// English demo recording and README screenshots (TAO_LANG=en).
// Arc, compressed to 45–75s: connect → live desktops → routed multi-node task
// → visible browser → synthesized briefing → distributed training.
// Writes stills + video into a staging dir and only publishes to docs/ + README
// after the whole run succeeds. Captions are overlaid onto the video afterward,
// so screenshots never contain them and the video never flickers.
//
// Prerequisites: a freshly provisioned fleet (`make fleet-down && make fleet-up`),
// a freshly started orchestrator on :4000, Claude credentials, Playwright
// Chromium, and ffmpeg. Prefer: `make portfolio-demo`. The script clicks Connect itself.
import { chromium } from "playwright";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const REC = path.resolve(ROOT, "recordings");
const ASSETS = path.resolve(ROOT, "docs/assets");
const MEDIA = path.resolve(ROOT, "docs/media");
const STAGING = path.join(REC, `portfolio-staging-${Date.now()}`);
const STAGE_ASSETS = path.join(STAGING, "assets");
const STAGE_MEDIA = path.join(STAGING, "media");
const STAGE_CAPTIONS = path.join(STAGING, "captions");
const STAGE_README = path.join(STAGING, "README.md");

for (const dir of [STAGE_ASSETS, STAGE_MEDIA, STAGE_CAPTIONS]) fs.mkdirSync(dir, { recursive: true });
fs.copyFileSync(path.join(ROOT, "README.md"), STAGE_README);

const BASE = process.env.BASE ?? "http://127.0.0.1:4000";
const VW = 1600;
const VH = 1000;
const NODE_IDS = ["node-1", "node-2", "node-3"];
const containers = {}; // node id → container name, filled from /api/nodes
const CAPTION_HOLD_MS = 3500;
const SYNTH_QUIET_MS = 5000;
const TARGET_VIDEO_MIN_S = 45;
const TARGET_VIDEO_MAX_S = 75;
const TARGET_VIDEO_S = 60;
const FPS = 30;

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

/** docker exec without a host shell — no $(...) / $wid expansion on the host. */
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
  // Run pgrep directly: a wrapping shell's own command line would match.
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
    }).trim().split(/\s+/);
    return dockerExec(container, ["xdotool", "getwindowname", ids.at(-1)], { env: ["DISPLAY=:1"] }).trim();
  } catch {
    return "";
  }
}

function browserLoaded(container) {
  const title = browserTitle(container);
  return Boolean(title) && !/^(about:blank|Untitled|New Tab|Chromium)/i.test(title);
}

async function type(loc, text, delay = 14) {
  await loc.click();
  await loc.fill("");
  await loc.pressSequentially(text, { delay });
}

// ---- Timeline ---------------------------------------------------------------
let videoOriginMs = 0;
const now = () => Date.now() - videoOriginMs;
const timeline = []; // { tMs, wait }
const captions = []; // { tMs, title, body, png }

function caption(title, body) {
  captions.push({ tMs: now(), title, body });
}

/** Run `fn` and mark that stretch of the recording as a wait to speed up. */
async function waiting(fn) {
  timeline.push({ tMs: now(), wait: true });
  try {
    return await fn();
  } finally {
    timeline.push({ tMs: now(), wait: false });
  }
}

const holdReadable = (ms = CAPTION_HOLD_MS) => sleep(ms);

async function shot(page, assetName) {
  const dest = path.join(STAGE_ASSETS, assetName);
  await page.mouse.move(VW - 2, 2);
  await page.screenshot({ path: dest, type: "png" });
  console.log("SHOT", dest);
}

// ---- Orchestrator events ----------------------------------------------------
const tasks = []; // { id, target, status, nodes: {id: status}, errors: [] }
const streams = new Map(); // stream id → { text, changedAt }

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

// The orchestrator shows a placeholder briefing before the model streams its
// answer. Skip that placeholder, then wait until the text has settled.
const PLACEHOLDERS = [
  "Collecting each machine's output to assemble the final answer.",
  "Each machine kept its raw shard and only reported sufficient statistics:",
];

async function waitForBriefing(task, { timeout = 300000, label = "synthesis briefing" } = {}) {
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

// ---- Video ------------------------------------------------------------------
function buildSpeedSegments(durationMs) {
  const pts = [{ tMs: 0, wait: false }, ...timeline];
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

  // Keep readable stretches at 1x and fit the waits into the remaining budget.
  const maxHold = TARGET_VIDEO_MAX_S - 12;
  if (holdLen > maxHold) for (const s of holds) s.speed = holdLen / maxHold;
  const holdOut = Math.min(holdLen, maxHold);
  const budget = Math.max(TARGET_VIDEO_S - holdOut, 10);
  const waitSpeed = waitLen > budget ? waitLen / budget : 1;
  for (const s of waits) s.speed = waitSpeed;

  const total = segs.reduce((a, s) => a + (s.end - s.start) / s.speed, 0);
  if (total < TARGET_VIDEO_MIN_S) {
    throw new Error(`Recording is too short for a ${TARGET_VIDEO_MIN_S}s video (${total.toFixed(1)}s)`);
  }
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

function probeDuration(file) {
  const out = execFileSync(
    "ffprobe",
    ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", file],
    { encoding: "utf8" },
  ).trim();
  return Number(out);
}

async function renderCaptions(browser) {
  const ctx = await browser.newContext({ viewport: { width: VW, height: VH } });
  const page = await ctx.newPage();
  for (const [i, c] of captions.entries()) {
    await page.setContent(`<html><body style="margin:0;background:transparent">
      <div id="cap" style="
        position: fixed; left: 50%; bottom: 28px; transform: translateX(-50%);
        max-width: min(920px, 90vw); text-align: center; color: #e8eef6;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
        background: rgba(5, 10, 18, 0.78); border: 1px solid rgba(45, 212, 191, 0.35);
        border-radius: 10px; padding: 10px 18px; box-shadow: 0 8px 28px rgba(0,0,0,.45);">
        <div id="t" style="font-size:22px;font-weight:700;letter-spacing:-.02em;line-height:1.25"></div>
        <div id="b" style="margin-top:4px;font-size:14px;font-weight:500;color:rgba(230,237,243,.88);line-height:1.45"></div>
      </div></body></html>`);
    await page.evaluate(({ title, body }) => {
      document.getElementById("t").textContent = title;
      document.getElementById("b").textContent = body;
    }, { title: c.title, body: c.body });
    c.png = path.join(STAGE_CAPTIONS, `${i}.png`);
    await page.screenshot({ path: c.png, type: "png", omitBackground: true });
  }
  await ctx.close();
}

function compressVideo(inputWebm, outputMp4, durationMs) {
  const segs = buildSpeedSegments(durationMs);
  const parts = [`[0:v]split=${segs.length}${segs.map((_, i) => `[s${i}]`).join("")}`];
  segs.forEach((s, i) => {
    parts.push(
      `[s${i}]trim=${s.start.toFixed(3)}:${s.end.toFixed(3)},setpts=(PTS-STARTPTS)/${s.speed.toFixed(4)}[v${i}]`,
    );
  });
  parts.push(`${segs.map((_, i) => `[v${i}]`).join("")}concat=n=${segs.length}:v=1:a=0,fps=${FPS}[c0]`);
  captions.forEach((c, i) => {
    const from = toOutputTime(segs, c.tMs);
    const to = i + 1 < captions.length ? toOutputTime(segs, captions[i + 1].tMs) : TARGET_VIDEO_MAX_S + 60;
    parts.push(`[c${i}][${i + 1}:v]overlay=0:0:enable='gte(t,${from.toFixed(3)})*lt(t,${to.toFixed(3)})'[c${i + 1}]`);
  });
  parts.push(`[c${captions.length}]format=yuv420p[outv]`);

  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-loglevel",
      "error",
      "-i",
      inputWebm,
      ...captions.flatMap((c) => ["-i", c.png]),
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
      "-movflags",
      "+faststart",
      outputMp4,
    ],
    { stdio: "inherit" },
  );
  const duration = probeDuration(outputMp4);
  console.log("VIDEO duration(s):", duration.toFixed(1), "segments:", segs.length);
  if (!(duration >= TARGET_VIDEO_MIN_S - 1 && duration <= TARGET_VIDEO_MAX_S + 1)) {
    throw new Error(`Video length ${duration.toFixed(1)}s is outside ${TARGET_VIDEO_MIN_S}-${TARGET_VIDEO_MAX_S}s`);
  }
  return duration;
}

// ---- Publishing -------------------------------------------------------------
function wireReadmeShot(md, marker, relativeAsset, alt) {
  const start = `<!-- PORTFOLIO_SHOT_${marker} -->`;
  const end = `<!-- /PORTFOLIO_SHOT_${marker} -->`;
  const img = `\n  <img src="${relativeAsset}" alt="${alt}" width="100%" />\n`;
  if (!md.includes(start) || !md.includes(end)) {
    throw new Error(`README marker missing: ${marker}`);
  }
  const re = new RegExp(`${start}[\\s\\S]*?${end}`);
  return md.replace(re, `${start}${img}${end}`);
}

function labelDemoLink(md, duration) {
  const re = /(<a href="docs\/media\/demo-short\.mp4">)[^<]*(<\/a>)/;
  if (!re.test(md)) throw new Error("README demo link missing");
  const seconds = Math.round(duration / 5) * 5;
  return md.replace(re, `$1Watch the ~${seconds}-second demo$2`);
}

function publishStaging(stageMp4) {
  fs.mkdirSync(ASSETS, { recursive: true });
  fs.mkdirSync(MEDIA, { recursive: true });
  for (const name of fs.readdirSync(STAGE_ASSETS)) {
    fs.copyFileSync(path.join(STAGE_ASSETS, name), path.join(ASSETS, name));
  }
  fs.copyFileSync(stageMp4, path.join(MEDIA, "demo-short.mp4"));
  fs.copyFileSync(STAGE_README, path.join(ROOT, "README.md"));
  console.log("Published staging → docs/assets, docs/media/demo-short.mp4, README.md");
}

// ---- Recording --------------------------------------------------------------
if ((await api("/api/nodes")).length) {
  throw new Error("The fleet is already connected. Restart the orchestrator so the recording starts on the Connect screen.");
}
await api("/api/settings", { lang: "en" });

let exitCode = 0;
const browser = await chromium.launch();
const ctx = await browser.newContext({
  viewport: { width: VW, height: VH },
  recordVideo: { dir: STAGING, size: { width: VW, height: VH } },
});
const page = await ctx.newPage();
const video = page.video();
videoOriginMs = Date.now();
watchEvents(page);

try {
  await page.goto(BASE);

  // (0) Connect screen → Connect the fleet (nodes may start powered off)
  const connectBtn = page.locator('[data-testid="connect-btn"]');
  await connectBtn.waitFor({ timeout: 30000 });
  await pollUntil(() => connectBtn.isEnabled(), { timeout: 15000, label: "discoverable machines" });
  caption(
    "Connect a fleet of real Linux machines",
    "Each node is a full desktop. The orchestrator powers them on and streams every screen live.",
  );
  await holdReadable();
  await shot(page, "feature-connect.png");

  await waiting(async () => {
    await connectBtn.click();
    await page.locator('[data-testid="node-select"]').first().waitFor({ timeout: 60000 });
    await page.locator('[data-testid="vnc-node-3"]').waitFor({ timeout: 90000 });
    await page.locator('[data-testid="vnc-node-1"]').waitFor({ timeout: 90000 });
    await page.locator('[data-testid="vnc-node-2"]').waitFor({ timeout: 90000 });
    await sleep(3000); // let the noVNC streams paint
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

  caption(
    "Live desktops, tiled in one window",
    "Three independent Linux machines. Claude Code runs on each screen you can watch.",
  );
  await holdReadable();

  // (1) Open one machine full-screen
  await page.locator('[aria-label="Open node-1 remote desktop"]').click({ timeout: 10000 });
  await waiting(() => sleep(2000));
  caption(
    "Click any tile for a full remote desktop",
    "Talk to that node's agent directly. Esc returns to the fleet.",
  );
  await holdReadable();
  await shot(page, "feature-desktop.png");
  await page.keyboard.press("Escape");
  await sleep(500);

  // (2) Harness
  await page.click('[data-testid="nav-customize"]');
  caption(
    "An editable AgentOS harness",
    "Hooks, skills, and routing profile are injected into every worker prompt.",
  );
  await holdReadable();
  await shot(page, "feature-harness.png");

  // (3) Automations canvas + visible browser on node-2
  await page.click('[data-testid="nav-automations"]');
  await page.locator('[data-testid="run-pipeline"]').waitFor({ timeout: 10000 });
  caption(
    "Assemble the distribution on a canvas",
    "Wire Web Research, File Search, and Data Analysis to the machines that hold the right data.",
  );
  await holdReadable();
  await shot(page, "feature-canvas.png");

  const beforePipeline = tasks.length;
  await page.click('[data-testid="run-pipeline"]');
  const pipeline = await nextTask("pipeline", beforePipeline);
  await waitForNodesBusy(pipeline, { timeout: 30000 });
  caption(
    "One task, routed across the fleet",
    "node-2 opens a real headed Chromium. The other nodes work their local files in parallel.",
  );
  await holdReadable(2000);
  await shot(page, "feature-running.png");
  await holdReadable(1500);

  await waiting(() =>
    pollUntil(
      () => {
        assertHealthy(pipeline);
        if (readNodeFile(containers["node-2"], "findings.md").trim()) {
          throw new Error("The browser finished before a page loaded on node-2");
        }
        return dockerHasChrome(containers["node-2"]) && browserLoaded(containers["node-2"]);
      },
      { timeout: 120000, every: 300, label: "a loaded Chromium page on node-2" },
    ),
  );
  await page.locator('[aria-label="Open node-2 remote desktop"]').click({ timeout: 10000 });
  caption("A real browser on a real screen", "Headed Chromium on the node desktop — not a search API.");
  await sleep(2000);
  if (!browserLoaded(containers["node-2"])) throw new Error("Chromium closed before the browser screenshot");
  await shot(page, "feature-browser.png");
  await holdReadable(1500);
  await page.keyboard.press("Escape");
  await sleep(400);

  await waiting(() => waitForBriefing(pipeline));
  for (const [id, f] of [["node-1", "answer.md"], ["node-2", "findings.md"], ["node-3", "analysis.md"]]) {
    if (!readNodeFile(containers[id], f).trim()) throw new Error(`${id} never wrote ${f}`);
  }
  if (readNodeFile(containers["node-2"], "findings.md").includes("No results extracted from the page.")) {
    throw new Error("The browser on node-2 found no search results");
  }
  caption(
    "Orchestrator synthesizes one briefing",
    "Partial results from each machine become a single answer in the chat.",
  );
  await holdReadable();
  await shot(page, "feature-synthesis.png");

  // (4) Distributed training
  caption(
    "Distributed training: shard, compute, combine",
    "The orchestrator reads dataset.csv, writes a shard.csv to each node, then fits exact least-squares from five stats per node.",
  );
  await page.locator('[data-testid="node-select"]').first().selectOption("train");
  await type(
    page.locator('[data-testid="composer-input"]').first(),
    "Shard the local dataset across the fleet and fit a model.",
  );
  const beforeTrain = tasks.length;
  await page.locator('[data-testid="send-btn"]').first().click();
  const train = await nextTask("train", beforeTrain);
  await waitForNodesBusy(train, { timeout: 30000 });
  await holdReadable(2000);
  await shot(page, "feature-training.png");
  await holdReadable(1000);

  await waiting(async () => {
    await waitForBriefing(train, { timeout: 240000, label: "training briefing" });
    const missing = NODE_IDS.filter((id) => !hasStats(containers[id]));
    if (missing.length) throw new Error(`No stats.json from ${missing.join(", ")}`);
  });

  caption(
    "True Agentic OS",
    "Work stays with the machine that has the data. Every agent works on a screen you can watch.",
  );
  await holdReadable();
  await shot(page, "hero.png");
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
  await renderCaptions(browser);
  await browser.close();
  const stageMp4 = path.join(STAGE_MEDIA, "demo-short.mp4");
  const duration = compressVideo(webm, stageMp4, endedMs);

  let md = fs.readFileSync(STAGE_README, "utf8");
  for (const name of ["hero", "feature-connect", "feature-desktop", "feature-harness", "feature-canvas",
    "feature-running", "feature-browser", "feature-synthesis", "feature-training"]) {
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
    "Train mode: nodes computing sufficient statistics on shard.csv while the orchestrator narrates sharding",
  );
  md = labelDemoLink(md, duration);
  fs.writeFileSync(STAGE_README, md);
  publishStaging(stageMp4);
} catch (err) {
  await browser.close().catch(() => {});
  console.error("Publish failed; docs/ left unchanged:", err?.message ?? err);
  console.error("Staging left at", STAGING);
  process.exit(1);
}
