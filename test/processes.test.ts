// F7: nothing keeps running.
import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { expect, test } from "vitest";
import { check } from "../dist/index.js";
import { Launcher } from "../dist/launch.js";
import type { Env } from "../dist/types.js";
import { CLI, env, folder, freePort, readText, run, verdicts } from "./fixture.js";

/** Notes that it lives, ten times a second, for a minute. */
const CHILD = 'const { writeFileSync } = require("node:fs"); setInterval(() => writeFileSync("beats/" + process.pid, String(Date.now())), 100); setTimeout(() => process.exit(), 60000);';
/** Starts a second program, and notes that it did. */
const withChild = (options: string, after: string): string =>
  `import { spawn } from "node:child_process";\nimport { writeFileSync } from "node:fs";\nconst child = spawn(process.execPath, ["-e", ${JSON.stringify(CHILD)}], ${options});\nwriteFileSync("pids/" + process.hrtime.bigint(), "");\nchild.unref();\n${after}`;
const FOLDERS = { "pids/.keep": "", "beats/.keep": "" };

const pids = (dir: string): string[] => readdirSync(path.join(dir, "pids")).filter((name) => name !== ".keep");
const beats = (dir: string): Map<string, string> => new Map(readdirSync(path.join(dir, "beats")).filter((name) => name !== ".keep").map((name) => [name, readText(path.join(dir, "beats", name))]));
/** Programs that still note that they live. A process number is not enough: the system gives it to other programs too. */
const left = async (dir: string): Promise<string[]> => {
  const before = beats(dir);
  await sleep(1000);
  return [...beats(dir)].filter(([name, beat]) => before.get(name) !== beat).map(([name]) => name);
};
const settings = (n: number): Record<string, string> => Object.fromEntries(Array.from({ length: n }, (_, i) => [`KEY_${i}`, `value-${i}`]));

test("the heartbeat shows a program that was not stopped", async () => {
  const dir = folder({ ...FOLDERS });
  const child = spawn(process.execPath, ["-e", CHILD], { cwd: dir, stdio: "ignore" });
  for (let i = 0; i < 200 && !beats(dir).size; i++) await sleep(50);
  expect(await left(dir)).toEqual([String(child.pid)]);
  child.kill();
  await new Promise((resolve) => child.on("exit", resolve));
  expect(await left(dir)).toEqual([]);
});

test("50 starts leave no program behind", async () => {
  const dir = folder({ "app.mjs": withChild('{ stdio: "ignore" }', "process.exit(process.env.KEY_0 ? 0 : 1);"), ".env.test": env(settings(24)), ...FOLDERS });
  const { starts } = await check({ dir, command: "node app.mjs", envFile: ".env.test", jobs: 3 });
  expect(starts).toBe(50);
  expect(pids(dir)).toHaveLength(50);
  expect(await left(dir)).toEqual([]);
});

test.for([
  ["a child that was detached, after its parent ended", '{ stdio: "ignore", detached: true }', "process.exit(0);"],
  ["a child that still holds the output", '{ stdio: "inherit", detached: true }', "process.exit(0);"],
])("%s is stopped", async ([, options, after]) => {
  const dir = folder({ "app.mjs": withChild(options!, after!), ".env.test": env(settings(2)), ...FOLDERS });
  await check({ dir, command: "node app.mjs", envFile: ".env.test" });
  expect(pids(dir)).toHaveLength(6);
  expect(await left(dir)).toEqual([]);
});

test("a server that ignores the request to stop is stopped, also through npm", async () => {
  const code = withChild('{ stdio: "ignore" }', 'process.on("SIGTERM", () => {});\nsetInterval(() => {}, 1000);\nconsole.log("listening");');
  const dir = folder({ "app.mjs": code, "package.json": '{ "scripts": { "start": "node app.mjs" } }', ".env.test": env(settings(1)), ...FOLDERS });
  const report = await check({ dir, command: "npm start", envFile: ".env.test", ready: { line: "listening" } });
  expect(verdicts(report)).toEqual({ "KEY_0 empty": "silent" });
  expect(report.startsWithout).toEqual(["KEY_0"]);
  expect(await left(dir)).toEqual([]);
});

// Windows has no way to ask an app to stop.
test.skipIf(process.platform === "win32")("an app gets time to clean up before it is stopped by force", async () => {
  const code = 'import { existsSync, rmSync, writeFileSync } from "node:fs";\nif (existsSync("lock")) throw new Error("already running");\nwriteFileSync("lock", "");\nprocess.on("SIGTERM", () => setTimeout(() => { rmSync("lock"); process.exit(); }, 3000));\nsetInterval(() => {}, 1000);\nconsole.log("listening");';
  expect(verdicts(await run(code, { A_KEY: "x" }, { ready: { line: "listening" } }))).toEqual({ "A_KEY empty": "silent" });
});

test("Ctrl+C stops the app too", async () => {
  const dir = folder({ "app.mjs": withChild('{ stdio: "ignore" }', "setInterval(() => {}, 1000);"), ".env.test": env(settings(1)), ...FOLDERS });
  const child = spawn(process.execPath, [CLI, "-e", ".env.test", "--line", "never", "--", "node app.mjs"], { cwd: dir, stdio: "ignore" });
  for (let i = 0; i < 200 && !pids(dir).length; i++) await sleep(50);
  expect(pids(dir)).toHaveLength(1);
  // On Windows, this ends the program at once. Windows then closes its jobs.
  child.kill("SIGINT");
  await new Promise((resolve) => child.on("exit", resolve));
  await sleep(500);
  expect(await left(dir)).toEqual([]);
});

test("after an interruption, no new app is started", async () => {
  const dir = folder({ ...FOLDERS, "app.mjs": withChild('{ stdio: "ignore" }', "setInterval(() => {}, 1000);") });
  const launcher = new Launcher("node app.mjs", dir);
  await launcher.start(process.env as Env);
  for (let i = 0; i < 400 && !beats(dir).size; i++) await sleep(50);
  await launcher.close();
  await expect(launcher.start(process.env as Env)).rejects.toThrow("interrupted");
  expect(pids(dir)).toHaveLength(1);
  expect(await left(dir)).toEqual([]);
});

test("a port that something else uses is not mistaken for the app", async () => {
  const port = await freePort();
  const server = http.createServer((_, response) => response.end()).listen(port);
  await expect(run("", { A_KEY: "x" }, { ready: { url: `http://localhost:${port}` } })).rejects.toThrow("Another program already answers");
  server.close();
});

test("an app that says it is ready and fails a moment later has failed", async () => {
  const code = 'console.log("ready");\nsetTimeout(() => { if (!process.env.A_KEY) throw new Error("no A_KEY"); }, 300);\nsetInterval(() => {}, 1000);';
  expect(verdicts(await run(code, { A_KEY: "x" }, { ready: { line: "ready" } }))).toEqual({ "A_KEY missing": "clear", "A_KEY empty": "clear" });
});

test("a tcp address, and the port of the app itself", async () => {
  const port = await freePort();
  const code = 'import net from "node:net";\nnet.createServer().listen(Number(process.env.MY_PORT || 0), "127.0.0.1");';
  const report = await run(code, { MY_PORT: String(port) }, { ready: { url: `tcp://127.0.0.1:${port}` }, seconds: 10, only: ["missing", "wrong type"] });
  expect(verdicts(report)).toEqual({ "MY_PORT wrong type": "vague" });
  expect(report.unsure).toEqual([{ setting: "MY_PORT", mistake: "missing", reason: `It is the port of tcp://127.0.0.1:${port}, so the app may have started on another one` }]);
});

test("a very talkative app does not fill the memory", async () => {
  const code = 'if (process.env.A_KEY) process.exit(0);\nfor (let i = 0; i < 40000; i++) console.log("x".repeat(100));\nconsole.error("Error: A_KEY is not set");\nprocess.exitCode = 1;';
  const report = await run(code, { A_KEY: "x" });
  expect(verdicts(report)).toEqual({ "A_KEY missing": "clear", "A_KEY empty": "clear" });
});
