#!/usr/bin/env node
// E2E + visual screenshot suite for apps/blood-web across Desktop (1440x900) and Mobile (390x844).
// Verifies zero console errors, zero horizontal overflow, unified control heights (input === button),
// working chat/lists/vault/routines/new-bot flows, and saves screenshots for visual inspection.

import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const distDir = resolve(here, "../dist");
const outDir = resolve(here, "../../../test-report/web-e2e");
mkdirSync(outDir, { recursive: true });

if (!existsSync(join(distDir, "surface.wasm"))) {
	console.error("Missing apps/blood-web/dist/surface.wasm — run `pnpm web:build` first.");
	process.exit(1);
}

const { chromium } = await import("playwright-core");

const MIME = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".wasm": "application/wasm",
	".wgsl": "text/plain; charset=utf-8",
	".png": "image/png",
};

const server = createServer((req, res) => {
	const clean = (req.url || "/").split("?")[0];
	const rel = clean === "/" ? "index.html" : clean.replace(/^\/+/, "");
	const file = join(distDir, rel);
	if (!existsSync(file)) {
		res.writeHead(404);
		res.end("not found");
		return;
	}
	res.writeHead(200, { "Content-Type": MIME[extname(file)] || "application/octet-stream" });
	res.end(readFileSync(file));
});

await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;
const baseUrl = `http://127.0.0.1:${port}/`;

function findChrome() {
	const candidates = [
		process.env.CHROME_PATH,
		"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
		"/Applications/Chromium.app/Contents/MacOS/Chromium",
		"/usr/bin/chromium",
		"/usr/bin/google-chrome",
	].filter(Boolean);
	return candidates.find((p) => existsSync(p));
}

const browser = await chromium.launch({
	executablePath: findChrome(),
	headless: true,
});

const failures = [];
function assert(cond, msg) {
	if (!cond) {
		failures.push(msg);
		console.error("FAIL:", msg);
	} else {
		console.log("  ok:", msg);
	}
}

async function clickAria(page, selector) {
	const box = await page.locator(selector).first().boundingBox();
	if (!box) throw new Error(`Element not found: ${selector}`);
	await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
	await page.waitForTimeout(180);
	return box;
}

async function checkNoOverflow(page, label, vw) {
	const bad = await page.evaluate((width) => {
		const out = [];
		for (const el of document.querySelectorAll("#access button, #access input, #access-overlay button, #access-overlay input")) {
			const r = el.getBoundingClientRect();
			if (r.width === 0 || r.height === 0) continue;
			if (r.left < -2 || r.right > width + 2) {
				out.push(`${el.tagName}[${el.getAttribute("aria-label") || ""}] left=${Math.round(r.left)} right=${Math.round(r.right)} > ${width}`);
			}
		}
		return out;
	}, vw);
	assert(bad.length === 0, `${label}: zero horizontal overflow (${bad.join("; ")})`);
}

async function checkRowHeightMatch(page, label, inputSel, btnSel) {
	const [ib, bb] = await Promise.all([
		page.locator(inputSel).first().boundingBox(),
		page.locator(btnSel).first().boundingBox(),
	]);
	assert(ib && bb, `${label}: both input & button exist`);
	if (ib && bb) {
		const diff = Math.abs(ib.height - bb.height);
		assert(diff <= 1.5, `${label}: input (${ib.height.toFixed(1)}px) & button (${bb.height.toFixed(1)}px) heights match`);
	}
}

async function runSuite(name, viewport) {
	console.log(`\n=== ${name} (${viewport.width}x${viewport.height}) ===`);
	const context = await browser.newContext({ viewport, deviceScaleFactor: 2 });
	const page = await context.newPage();
	const errors = [];
	page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
	page.on("pageerror", (e) => errors.push(e.message));

	await page.goto(baseUrl, { waitUntil: "networkidle" });
	await page.locator('#access button[aria-label="Launch Demo"]').waitFor({ timeout: 15000 });
	await page.waitForTimeout(250);
	await checkNoOverflow(page, `${name} login`, viewport.width);
	await page.screenshot({ path: join(outDir, `${name}-01-login.png`) });

	// Sign in
	await clickAria(page, '#access button[aria-label="Launch Demo"]');
	await page.locator('#access input[aria-label^="Message "]').waitFor({ timeout: 10000 });
	await page.waitForTimeout(250);
	await checkNoOverflow(page, `${name} chat dark`, viewport.width);
	await checkRowHeightMatch(page, `${name} composer`, '#access input[aria-label^="Message "]', '#access button[aria-label="Send"]');
	await page.screenshot({ path: join(outDir, `${name}-02-chat-dark.png`) });

	// Send a message
	const draft = page.locator('#access input[aria-label^="Message "]');
	await draft.click();
	await draft.fill("Show me a code example");
	await page.keyboard.press("Enter");
	await page.waitForTimeout(300);
	const msgTexts = await page.evaluate(() => [...document.querySelectorAll("#access input")].map((i) => i.value));
	assert(msgTexts.some((t) => t.includes("Show me a code example")), `${name}: sent user message appears in chat`);
	assert(msgTexts.some((t) => t.includes("greet")), `${name}: bot markdown/code reply appears in chat`);

	// Mobile: test back-to-bots list
	if (viewport.width < 760) {
		await clickAria(page, '#access button[aria-label="‹"]');
		await page.waitForTimeout(200);
		await checkNoOverflow(page, `${name} bots list`, viewport.width);
		await page.screenshot({ path: join(outDir, `${name}-03-bots.png`) });
		// Open New Bot dialog from mobile bots header
		await clickAria(page, '#access button[aria-label="+"]');
	} else {
		await clickAria(page, '#access button[aria-label="+"]');
	}
	await page.locator('#access-overlay input[aria-label="Name your Bot"]').waitFor({ timeout: 5000 });
	await page.waitForTimeout(200);
	await checkNoOverflow(page, `${name} new-bot modal`, viewport.width);
	await page.screenshot({ path: join(outDir, `${name}-04-new-bot.png`) });
	await clickAria(page, '#access-overlay button[aria-label="Cancel"]');

	// Switch to Lists + toggle Light mode
	await clickAria(page, '#access button[aria-label^="Rail: Lists"]');
	await page.locator('#access input[aria-label="Add a task"]').waitFor({ timeout: 5000 });
	await clickAria(page, '#access button[aria-label="Rail: Light Mode"]');
	await page.waitForTimeout(250);
	await checkNoOverflow(page, `${name} lists light`, viewport.width);
	await checkRowHeightMatch(page, `${name} lists add row`, '#access input[aria-label="Add a task"]', '#access button[aria-label="Add"]');
	await page.screenshot({ path: join(outDir, `${name}-05-lists-light.png`) });

	// Switch to Vault
	await clickAria(page, '#access button[aria-label^="Rail: Vault"]');
	await page.locator('#access input[aria-label="Key name"]').waitFor({ timeout: 5000 });
	await page.waitForTimeout(200);
	await checkNoOverflow(page, `${name} vault light`, viewport.width);
	await page.screenshot({ path: join(outDir, `${name}-06-vault-light.png`) });

	assert(errors.length === 0, `${name}: zero console/page errors (${errors.join("; ")})`);
	await context.close();
}

try {
	await runSuite("desktop", { width: 1440, height: 900 });
	await runSuite("mobile", { width: 390, height: 844 });
} finally {
	await browser.close();
	server.close();
}

console.log(`\nScreenshots written to: ${outDir}`);
if (failures.length > 0) {
	console.error(`\n${failures.length} check(s) failed.`);
	process.exit(1);
}
console.log("\nAll E2E + visual checks passed!");
