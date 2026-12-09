// Scratch Peckboard for release-testing checks. Run it from the Peckboard
// checkout root (as a background task):
//
//   node peck-plugins/release-testing/scripts/scratch-peckboard.mjs
//
// Env: RT_WASM (default peck-plugins/release-testing/dist/plugin.wasm),
// RT_BIN (default target/verify/peckboard), RT_SCRATCH_DIR (default
// tmp-rt-scratch), RT_FROM_REGISTRY=1 (install release-testing from the
// public plugin registry after boot instead of copying RT_WASM; checks a
// release the way a user gets it).
//
// Starts its own server (fresh data dir + HOME inside the checkout, random
// high port, PECKBOARD_NO_RESUME=1), installs the plugin by copying the wasm
// to <data>/plugins/release-testing.wasm before boot, approves it, registers a
// sample git repository (three commits) as a folder, writes connection info
// (base URL, login, token, folder id) to tmp-rt-scratch/info.json, then
// waits. Create the file tmp-rt-scratch/stop to stop ONLY this server and
// delete its data dir and HOME; then remove tmp-rt-scratch/.
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

// RT_SCRATCH_DIR names the control directory (default tmp-rt-scratch), so two
// workers can run their own scratch servers at the same time.
const root = path.resolve(process.env.RT_SCRATCH_DIR || "tmp-rt-scratch");
const stopFile = path.join(root, "stop");
fs.mkdirSync(root, { recursive: true });
fs.rmSync(stopFile, { force: true });
const D = fs.mkdtempSync(path.resolve("tmp-rt-data-"));
const HOME = fs.mkdtempSync(path.resolve("tmp-rt-home-"));
fs.mkdirSync(path.join(D, "plugins"));
const fromRegistry = process.env.RT_FROM_REGISTRY === "1";
const wasm = process.env.RT_WASM || "peck-plugins/release-testing/dist/plugin.wasm";
if (!fromRegistry) fs.copyFileSync(wasm, path.join(D, "plugins/release-testing.wasm"));

// Sample repository with three commits.
const repo = path.join(HOME, "proj", "sample");
fs.mkdirSync(repo, { recursive: true });
const git = (...a) => execFileSync("git", ["-C", repo, ...a], { env: { ...process.env, HOME } }).toString();
git("init", "-q", "-b", "main");
git("config", "user.email", "rt@example.invalid");
git("config", "user.name", "rt");
for (const n of [1, 2, 3]) {
  fs.writeFileSync(path.join(repo, "app.js"), `export const v = ${n};\n`);
  git("add", "app.js");
  git("commit", "-q", "-m", `commit ${n}`);
}

const PORT = 20000 + Math.floor(Math.random() * 10000);
const base = `http://127.0.0.1:${PORT}`;
const USER = "admin";
const PASS = "rt-scratch-pass-123";
const bin = process.env.RT_BIN || "target/verify/peckboard";
const srv = spawn(bin, ["--data-dir", D, "--port", String(PORT), "--https-port", String(PORT + 1)], {
  env: {
    ...process.env,
    HOME,
    PECKBOARD_NO_RESUME: "1",
    PECKBOARD_PREINSTALL_PLUGINS: "mock",
    PECKBOARD_BOOTSTRAP_USERNAME: USER,
    PECKBOARD_BOOTSTRAP_PASSWORD: PASS,
    PECKBOARD_CLAUDE_MODEL_DISCOVERY: "0",
    PECKBOARD_TTS_DOWNLOAD: "0",
  },
});
const logPath = path.join(root, "server.log");
const logStream = fs.createWriteStream(logPath);
srv.stdout.pipe(logStream);
srv.stderr.pipe(logStream);
console.log("server pid", srv.pid, "port", PORT, "data", D);

let stopping = false;
async function stop(code) {
  if (stopping) return;
  stopping = true;
  if (srv.exitCode === null) {
    srv.kill("SIGTERM");
    await new Promise((r) => {
      const t = setTimeout(() => {
        srv.kill("SIGKILL");
        r();
      }, 10000);
      srv.on("exit", () => {
        clearTimeout(t);
        r();
      });
    });
  }
  fs.rmSync(D, { recursive: true, force: true });
  fs.rmSync(HOME, { recursive: true, force: true });
  fs.rmSync(path.join(root, "info.json"), { force: true });
  console.log("stopped; removed", D, HOME);
  process.exit(code);
}
process.on("SIGTERM", () => stop(0));
process.on("SIGINT", () => stop(0));
srv.on("exit", (c) => {
  if (!stopping) {
    console.error("server exited early", c);
    stop(1);
  }
});

const j = async (method, p, body, tok) => {
  const r = await fetch(base + p, {
    method,
    headers: { "content-type": "application/json", ...(tok ? { authorization: "Bearer " + tok } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const t = await r.text();
  if (!r.ok) throw new Error(`${method} ${p} ${r.status}: ${t.slice(0, 300)}`);
  return t ? JSON.parse(t) : null;
};

try {
  let token = null;
  for (let i = 0; i < 120 && !token; i++) {
    await new Promise((r) => setTimeout(r, 500));
    try {
      ({ token } = await j("POST", "/api/auth/login", { username: USER, password: PASS }));
    } catch (_e) {}
  }
  if (!token) throw new Error("login never succeeded");
  await j("POST", "/api/settings/setup/complete", null, token).catch((e) => console.log("setup:", e.message));
  if (fromRegistry) {
    const inst = await j("POST", "/api/plugins/registry/install", { id: "release-testing" }, token);
    console.log("registry install:", JSON.stringify(inst));
  }
  await j("POST", "/api/plugins/release-testing/approval", { decision: "approve" }, token);
  await new Promise((r) => setTimeout(r, 1500));
  const folder = await j("POST", "/api/folders", { name: "sample", path: repo }, token);
  const info = { base, port: PORT, user: USER, pass: PASS, token, data: D, home: HOME, repo, folder_id: folder.id, pid: srv.pid };
  fs.writeFileSync(path.join(root, "info.json"), JSON.stringify(info, null, 2));
  console.log("ready", base);
} catch (e) {
  console.error("FAIL", e.message);
  await stop(1);
}

const poll = setInterval(() => {
  if (fs.existsSync(stopFile)) {
    clearInterval(poll);
    fs.rmSync(stopFile, { force: true });
    stop(0);
  }
}, 1000);
