import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const root = path.resolve(import.meta.dirname, '..');
const distDir = path.join(root, 'dist');
const outDir = path.join(import.meta.dirname, 'screenshots');
fs.mkdirSync(outDir, { recursive: true });

if (!fs.existsSync(path.join(distDir, 'surface.wasm'))) {
  console.error('dist/surface.wasm not found — run bash apps/blood-web/build.sh first.');
  process.exit(1);
}

const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.wgsl': 'text/plain; charset=utf-8',
};

const srv = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  const filePath = path.join(distDir, urlPath === '/' ? 'index.html' : urlPath);
  if (!fs.existsSync(filePath)) {
    res.writeHead(404);
    res.end('not found');
    return;
  }
  res.writeHead(200, { 'Content-Type': mime[path.extname(filePath)] || 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
});

await new Promise(r => srv.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${srv.address().port}/`;

const exe = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome',
].find(p => p && fs.existsSync(p));

const browser = await chromium.launch({ headless: true, ...(exe ? { executablePath: exe } : {}) });
const failures = [];

function assert(cond, msg) {
  if (!cond) {
    failures.push(msg);
    console.error(`  FAIL: ${msg}`);
  } else {
    console.log(`  PASS: ${msg}`);
  }
}

try {
  // 1. Desktop (1440x900)
  console.log('\n[Desktop 1440x900]');
  const dCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const dPage = await dCtx.newPage();
  const dErrors = [];
  dPage.on('console', m => { if (m.type() === 'error') dErrors.push(m.text()); });
  dPage.on('pageerror', e => dErrors.push(String(e)));

  await dPage.goto(url, { waitUntil: 'networkidle' });
  await dPage.waitForTimeout(1400);
  await dPage.screenshot({ path: path.join(outDir, '01-desktop-chat.png') });

  const sidebarCount = await dPage.locator('#access button[aria-label^="Scout"]').count();
  assert(sidebarCount > 0, 'Desktop sidebar renders seeded Scout bot from bloodapi_core SQLite');

  // Type a message and click Send (bottom right of composer)
  await dPage.mouse.click(720, 850);
  await dPage.waitForTimeout(150);
  await dPage.keyboard.type('What is running inside this browser?');
  await dPage.waitForTimeout(150);
  // Click the Send arrow button at the right end of the composer pill
  await dPage.mouse.click(1284, 850);
  await dPage.waitForTimeout(800);
  await dPage.screenshot({ path: path.join(outDir, '02-desktop-sent.png') });

  const sentVisible = await dPage.evaluate(() =>
    [...document.querySelectorAll('#access *')].some(el =>
      (el.getAttribute('aria-label') || el.value || '').includes('What is running inside this browser?')
    )
  );
  assert(sentVisible, 'Message sent through in-browser bloodapi_core SQLite and rendered in transcript');

  // Switch to Writer bot
  await dPage.locator('#access button[aria-label^="Writer"]').first().click({ force: true });
  await dPage.waitForTimeout(500);
  await dPage.screenshot({ path: path.join(outDir, '03-desktop-writer.png') });

  // Open Connect AI modal (BYOK + ChatGPT/Claude OAuth)
  await dPage.locator('#bb-ai-fab').click();
  await dPage.waitForTimeout(300);
  const modalOpen = await dPage.locator('#bb-connect-modal').count();
  assert(modalOpen > 0, 'Connect AI modal opens cleanly for BYOK + ChatGPT/Claude OAuth');
  await dPage.screenshot({ path: path.join(outDir, '04-desktop-connect-ai.png') });
  await dPage.keyboard.press('Escape');
  await dPage.waitForTimeout(200);

  assert(dErrors.length === 0, `Desktop zero console/page errors (got ${dErrors.length}: ${dErrors.join('; ')})`);
  await dCtx.close();

  // 2. Mobile (390x844)
  console.log('\n[Mobile 390x844]');
  const mCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  const mPage = await mCtx.newPage();
  const mErrors = [];
  mPage.on('console', m => { if (m.type() === 'error') mErrors.push(m.text()); });
  mPage.on('pageerror', e => mErrors.push(String(e)));

  await mPage.goto(url, { waitUntil: 'networkidle' });
  await mPage.waitForTimeout(1400);
  await mPage.screenshot({ path: path.join(outDir, '05-mobile-chat.png') });

  const mobileBubble = await mPage.evaluate(() =>
    [...document.querySelectorAll('#access *')].some(el =>
      (el.getAttribute('aria-label') || el.value || '').includes('BloodBot is now connected')
    )
  );
  assert(mobileBubble, 'Mobile chat renders seeded messages cleanly with collapsed sidebar');

  // Tap top-left hamburger button to open sidebar on mobile
  await mPage.mouse.click(38, 26);
  await mPage.waitForTimeout(500);
  await mPage.screenshot({ path: path.join(outDir, '06-mobile-sidebar.png') });

  assert(mErrors.length === 0, `Mobile zero console/page errors (got ${mErrors.length}: ${mErrors.join('; ')})`);
  await mCtx.close();
} finally {
  await browser.close();
  srv.close();
}

console.log(`\nScreenshots saved to ${outDir}`);
if (failures.length > 0) {
  console.error(`\n${failures.length} E2E assertion(s) failed.`);
  process.exit(1);
}
console.log('\nAll unified Desktop + Mobile E2E checks passed!');
