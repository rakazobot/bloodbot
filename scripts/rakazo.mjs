import { execFileSync } from "node:child_process";
import {
	readFileSync,
	writeFileSync,
	existsSync,
	mkdirSync,
	copyFileSync,
	symlinkSync,
	readlinkSync,
	lstatSync,
	unlinkSync,
} from "node:fs";
import { resolve, dirname } from "node:path";

const root = process.cwd();
const command = process.argv[2];
const upstream =
	process.env.RAKAZO_SOURCE || "https://github.com/elie222/rakazo.git";
const run = (cwd, bin, ...args) =>
	execFileSync(bin, args, { cwd, stdio: "inherit" });
const git = (cwd, ...args) =>
	execFileSync("git", args, { cwd, encoding: "utf8" }).trimEnd();
const pin = (name) => {
	const sha = readFileSync(name + ".lock", "utf8").trim();
	if (!/^[a-f0-9]{40}$/.test(sha))
		throw Error("Invalid commit in " + name + ".lock");
	return sha;
};
if (command === "update") {
	const next = git(
		root,
		"ls-remote",
		"--exit-code",
		upstream,
		"refs/heads/main",
	).split("\t")[0];
	if (!/^[a-f0-9]{40}$/.test(next)) throw Error("Missing upstream main");
	writeFileSync("rakazo.lock", next + "\n");
	process.exit(0);
}
function checkout(url, sha) {
	const dir = resolve(".rakazo", sha);
	if (!existsSync(dir + "/.git")) run(root, "git", "init", "-q", dir);
	if (!existsSync(dir + "/.git/ready")) {
		run(dir, "git", "fetch", "--no-tags", "--depth=1", url, sha);
		run(dir, "git", "checkout", "--detach", sha);
		writeFileSync(dir + "/.git/ready", sha);
	}
	if (git(dir, "rev-parse", "HEAD") !== sha)
		throw Error("Unexpected workspace HEAD");
	return dir;
}
const ws = checkout(upstream, pin("rakazo"));
const work = (...args) => run(ws, ...args);
const paths = [
	"apps/blood-bot",
	"packages/testkit/src/blood-bot",
	"packages/*/scripts/*blood*",
];
const files = (cwd, ...flags) =>
	git(cwd, "ls-files", "-z", ...flags, "--", ...paths)
		.split("\0")
		.filter(Boolean);
const manifest = ws + "/.git/client-files";
const previous = existsSync(manifest)
	? JSON.parse(readFileSync(manifest))
	: files(ws);
const current = files(
	root,
	"--cached",
	"--others",
	"--exclude-standard",
).filter((f) => existsSync(f));
for (const f of previous) {
	if (!current.includes(f) && existsSync(ws + "/" + f))
		unlinkSync(ws + "/" + f);
}
for (const f of current) {
	const to = ws + "/" + f;
	mkdirSync(dirname(to), { recursive: true });
	if (lstatSync(to, { throwIfNoEntry: false })?.isSymbolicLink())
		unlinkSync(to);
	if (lstatSync(f).isSymbolicLink()) symlinkSync(readlinkSync(f), to);
	else if (!existsSync(to) || !readFileSync(f).equals(readFileSync(to)))
		copyFileSync(f, to);
}
writeFileSync(manifest, JSON.stringify(current));
console.log("Rakazo workspace", ws);
if (command === "setup" || !existsSync(ws + "/.git/installed")) {
	work("pnpm", "install", "--frozen-lockfile");
	work("pnpm", "db:generate");
	writeFileSync(ws + "/.git/installed", "ok");
}
const pkg = JSON.parse(readFileSync(ws + "/package.json"));
Object.assign(pkg.scripts, JSON.parse(readFileSync("scripts/commands.json")));
writeFileSync(ws + "/package.json", JSON.stringify(pkg, null, 2) + "\n");
const assets = ws + "/test-report/shared";
mkdirSync(assets, { recursive: true });
const tsx = (...args) => work("pnpm", "exec", "tsx", ...args);
if (command === "sync" || command === "setup" || command === "parity") {
	const routesTarget = resolve(root, "apps/blood-bot/rpc_routes.blood");
	tsx("packages/core/scripts/blood-bot-contracts.mts", routesTarget);
	copyFileSync(routesTarget, ws + "/apps/blood-bot/rpc_routes.blood");
	tsx("packages/core/scripts/blood-bot-assets.mts", assets);
	tsx("packages/i18n/scripts/blood-meetings.mts", assets);
	tsx("packages/page-kit/scripts/blood-page.mts", assets + "/page.json");
	tsx(
		"packages/page-kit/scripts/verify-blood-lists.mts",
		assets + "/page.json",
	);
}
if (command === "parity") {
	copyFileSync("scripts/parity.mts", ws + "/parity.mts");
	execFileSync("pnpm", ["exec", "tsx", "parity.mts"], {
		cwd: ws,
		stdio: "inherit",
		env: { ...process.env, BLOODBOT_ROOT: root },
	});
}
const build = (...args) => work("bash", "apps/blood-bot/build.sh", ...args);
if (["build", "dev", "benchmark"].includes(command)) build();
if (["verify", "benchmark"].includes(command)) build("--verify");
if (command === "benchmark") work("bash", "apps/blood-bot/benchmark.sh");
if (command === "dev") work("bash", "apps/blood-bot/local.sh");
if (command === "verify") work("bash", "apps/blood-bot/local.sh", "--verify");
