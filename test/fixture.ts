import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll } from "vitest";
import { check, type Options } from "../dist/index.js";
import type { Report } from "../dist/types.js";

// Vitest sets it. Then .env.test would be a file that apps read by themselves.
delete process.env.NODE_ENV;

const created: string[] = [];
const servers: Server[] = [];
afterAll(() => {
  servers.forEach((server) => server.close());
  for (const dir of created) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

export type Files = Record<string, string | null>;

export function write(dir: string, files: Files): void {
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(dir, name);
    if (content === null) rmSync(file, { recursive: true });
    else {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, content);
    }
  }
}

export function folder(files: Files = {}): string {
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), "honest-errors-test-")));
  created.push(dir);
  write(dir, files);
  return dir;
}

export const git = (dir: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

export function commit(dir: string, message: string): string {
  git(dir, "add", "-A");
  git(dir, "commit", "--quiet", "--allow-empty", "-m", message);
  return git(dir, "rev-parse", "HEAD");
}

export const env = (values: Record<string, string>): string => Object.entries(values).map(([name, value]) => `${name}=${value}\n`).join("");

/** Code that stops when one of these is not set, and says so. */
export const needs = (...names: string[]): string => names.map((name) => `if (!process.env.${name}) { console.error("Set ${name} first"); process.exit(1); }\n`).join("");

/** Check an app that is one file. It has started when it ends with code 0, unless `options` say otherwise. */
export const run = (code: string, values: Record<string, string>, options: Partial<Options> = {}, files: Files = {}): Promise<Report> =>
  check({ dir: folder({ "app.mjs": code, ".env.test": env(values), ...files }), command: "node app.mjs", envFile: ".env.test", ...options });

/** Verdicts by setting and mistake. */
export const verdicts = ({ results }: Report): Record<string, string> => Object.fromEntries(results.map(({ setting, mistake, verdict }) => [`${setting} ${mistake}`, verdict]));

export const freePort = async (): Promise<number> => {
  const server = createServer().listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
};

/** Something that listens, like a database. */
export const listener = async (): Promise<number> => {
  const server = createServer((socket) => void socket.on("error", () => {}).end()).listen(0, "127.0.0.1");
  servers.push(server);
  await new Promise((resolve) => server.once("listening", resolve));
  return (server.address() as AddressInfo).port;
};

export const CLI = path.resolve(import.meta.dirname, "../dist/cli.js");

/** Run the real command. */
export function cli(args: string[], cwd: string, more: NodeJS.ProcessEnv = {}): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], { cwd, env: { ...process.env, ...more } });
    let [stdout, stderr] = ["", ""];
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

export const readText = (file: string): string => readFileSync(file, "utf8");
