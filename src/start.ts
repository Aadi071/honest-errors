import http from "node:http";
import https from "node:https";
import net from "node:net";
import { stripVTControlCharacters } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import type { Launcher } from "./launch.js";
import { SetupError, type Env } from "./types.js";

/** How to see that the app has started. Without both, it has to end with code 0. */
export interface Ready {
  /** An address that answers: http, https or tcp. */
  url?: string;
  /** A text that the app prints. */
  line?: string;
}

export interface Start {
  /** `taken`: another program uses the port, so this start says nothing. */
  outcome: "started" | "failed" | "stuck" | "taken";
  output: string;
  /** How long it took to start or to fail. */
  seconds: number;
  code?: number | null;
  /** The last answer of the address. */
  status?: number;
}

const POLL_MS = 50;
/** An app can say that it is ready, and fail a moment later. */
const SETTLE_MS = 1000;
/** How long the port may stay in use after the app was stopped. */
const FREE_MS = 10_000;
const TAKEN = /EADDRINUSE|address (is )?already in use|port \d+ is (already )?(in use|allocated)|only one usage of each socket address/i;

/** The status that the address gives. For tcp, 200 means that something listens. */
export function answer(url: string): Promise<number | undefined> {
  const { protocol, hostname, port } = new URL(url);
  return new Promise((resolve) => {
    const nothing = (): void => resolve(undefined);
    if (protocol === "tcp:") {
      const socket = net.connect({ host: hostname.replace(/^\[|\]$/g, ""), port: Number(port), timeout: 2000 }, () => {
        socket.destroy();
        resolve(200);
      });
      socket.on("error", nothing).on("timeout", () => socket.destroy()).on("close", nothing);
      return;
    }
    // A local server often has a certificate that nobody signed.
    const options = { timeout: 2000, agent: false, rejectUnauthorized: false };
    const request = (protocol === "https:" ? https : http).get(url, options, (response) => {
      response.destroy();
      resolve(response.statusCode);
    });
    request.on("error", nothing).on("timeout", () => request.destroy()).on("close", nothing);
  });
}

async function waitUntilFree(url: string): Promise<void> {
  for (const end = Date.now() + FREE_MS; (await answer(url)) !== undefined; await sleep(200)) {
    if (Date.now() > end) throw new SetupError(`Another program already answers at ${url}. Stop it first, or use another port.`);
  }
}

/** Start the app once, see what happens, and stop it. */
export async function start(launcher: Launcher, env: Env, ready: Ready, seconds: number, slot = 0): Promise<Start> {
  for (let attempt = 1; ; attempt++) {
    const result = await once(launcher, env, ready, seconds, slot);
    if (result.outcome !== "failed" || !TAKEN.test(result.output)) return result;
    // The system can keep a port for a moment after the last start.
    if (attempt === 3) return { ...result, outcome: "taken" };
    await sleep(1000);
  }
}

async function once(launcher: Launcher, env: Env, { url, line }: Ready, limit: number, slot: number): Promise<Start> {
  if (url) await waitUntilFree(url);
  const app = await launcher.start(env, slot);
  const began = Date.now();
  const passed = (): number => (Date.now() - began) / 1000;
  let status: number | undefined;
  const isReady = async (): Promise<boolean> => {
    if (url) {
      status = (await answer(url)) ?? status;
      return status !== undefined && status < 500;
    }
    return line !== undefined && stripVTControlCharacters(app.output()).includes(line);
  };
  const result = (outcome: Start["outcome"], seconds = passed()): Start => {
    const ended = app.ended();
    return { outcome, seconds, output: stripVTControlCharacters(app.output()), ...(ended && { code: ended.code }), ...(status !== undefined && { status }) };
  };
  try {
    while (passed() < limit) {
      const ended = app.ended();
      if (ended) return result(ended.code === 0 && !url && line === undefined ? "started" : "failed");
      if (await isReady()) {
        const seconds = passed();
        for (const end = Date.now() + SETTLE_MS; Date.now() < end; await sleep(POLL_MS)) if (app.ended()) return result("failed");
        return result("started", seconds);
      }
      await sleep(POLL_MS);
    }
    return result("stuck");
  } finally {
    await app.stop();
  }
}
