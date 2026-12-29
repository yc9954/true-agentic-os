// Renders preview frames of the new 1920×1080 caption layout + title card
// using an existing README screenshot as the app content. Does not touch docs/.
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const OUT_DIR = process.env.OUT_DIR || "/opt/cursor/artifacts";
const APP = path.join(ROOT, "docs/assets/feature-running.png");
const OUT_W = 1920;
const OUT_H = 1080;
const CAPTION_H = 168;
const APP_PAD_X = 80;
const APP_PAD_TOP = 40;
const APP_PANEL_W = OUT_W - APP_PAD_X * 2;
const APP_PANEL_H = OUT_H - APP_PAD_TOP - CAPTION_H - 28;
const FONT = "'Inter', 'SF Pro Text', 'Helvetica Neue', 'Noto Sans', 'Liberation Sans', Arial, sans-serif";
const BG = "#0a0c10";
const FG = "#f4f6f8";
const MUTED = "#9aa3ad";
const ACCENT = "#2dd4bf";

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

fs.mkdirSync(OUT_DIR, { recursive: true });

function esc(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function titleHtml(line) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  ${fontFaceCss()}
  html,body{margin:0;width:${OUT_W}px;height:${OUT_H}px;background:${BG};color:${FG};
    font-family:${FONT};display:flex;align-items:center;justify-content:center;}
  .wrap{max-width:1180px;padding:48px;text-align:center;}
  .brand{font-size:18px;font-weight:600;letter-spacing:.18em;text-transform:uppercase;color:${ACCENT};margin:0 0 28px;}
  .line{font-size:46px;font-weight:600;letter-spacing:-.03em;line-height:1.2;margin:0;}
  </style></head><body><div class="wrap">
    <p class="brand">True Agentic OS</p>
    <p class="line">${esc(line)}</p>
  </div></body></html>`;
}

function captionPreviewHtml({ appSrc, step, title, body }) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  ${fontFaceCss()}
  html,body{margin:0;width:${OUT_W}px;height:${OUT_H}px;background:${BG};overflow:hidden;}
  .app{position:absolute;left:${APP_PAD_X}px;top:${APP_PAD_TOP}px;width:${APP_PANEL_W}px;height:${APP_PANEL_H}px;
    border-radius:12px;overflow:hidden;box-shadow:0 18px 60px rgba(0,0,0,.45);
    border:1px solid rgba(255,255,255,.08);background:#000;}
  .app img{width:100%;height:100%;object-fit:cover;display:block;}
  .band{position:absolute;left:0;right:0;bottom:0;height:${CAPTION_H}px;background:${BG};
    display:flex;align-items:center;justify-content:center;padding:0 ${APP_PAD_X}px;box-sizing:border-box;}
  .inner{width:100%;max-width:1600px;}
  .step{font-family:${FONT};font-size:15px;font-weight:600;letter-spacing:.14em;text-transform:uppercase;
    color:${ACCENT};margin:0 0 8px;}
  .title{font-family:${FONT};font-size:40px;font-weight:600;letter-spacing:-.025em;line-height:1.15;
    color:${FG};margin:0;}
  .body{font-family:${FONT};font-size:22px;font-weight:450;line-height:1.35;color:${MUTED};margin:8px 0 0;}
  </style></head><body>
  <div class="app"><img src="${esc(appSrc)}" alt=""></div>
  <div class="band"><div class="inner">
    <p class="step">Step ${esc(String(step))}</p>
    <p class="title">${esc(title)}</p>
    <p class="body">${esc(body)}</p>
  </div></div>
  </body></html>`;
}

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: OUT_W, height: OUT_H }, deviceScaleFactor: 1 });
const page = await ctx.newPage();

const titleOut = path.join(OUT_DIR, "demo-title-card-preview.png");
await page.setContent(
  titleHtml("One AI director runs agents on several computers at once — and you watch every screen."),
  { waitUntil: "load" },
);
await page.evaluate(async () => {
  if (document.fonts?.ready) await document.fonts.ready;
});
await page.screenshot({ path: titleOut, type: "png" });
console.log("Wrote", titleOut);

const captionOut = path.join(OUT_DIR, "demo-caption-layout-preview.png");
const appData = `data:image/png;base64,${fs.readFileSync(APP).toString("base64")}`;
await page.setContent(
  captionPreviewHtml({
    appSrc: appData,
    step: 4,
    title: "Everyone works together",
    body: "The director starts the job. All three machines run at once.",
  }),
  { waitUntil: "load" },
);
await page.evaluate(async () => {
  if (document.fonts?.ready) await document.fonts.ready;
});
await page.screenshot({ path: captionOut, type: "png" });
console.log("Wrote", captionOut);

await browser.close();
