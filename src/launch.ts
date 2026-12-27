import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { SetupError, type Env } from "./types.js";

const execute = promisify(execFile);
const WINDOWS = process.platform === "win32";

/** In the settings of every app that this tool starts. It finds programs that left the group of their parent. */
const MARKER = "HONEST_ERRORS";
/** Time to close files and connections before the app is stopped by force. Windows has no such signal. */
const GRACE_MS = 10_000;
/** The same, for an app that did not stop in that time, and after Ctrl+C. */
const SHORT_GRACE_MS = 2000;
/** An app that repeats an error without a pause must not fill the memory. The start and the end of each stream are kept. */
const MOST_OUTPUT = 200_000;

export interface App {
  output(): string;
  /** `undefined` while it runs. */
  ended(): { code: number | null } | undefined;
  /** Stop the app and everything it started. */
  stop(): Promise<void>;
}

const active = new Set<Launcher>();
/** One is enough for all apps that run at the same time. */
let shared: Promise<Jobs | undefined> | undefined;
let launchers = 0;
/** For Ctrl+C: leave nothing behind. */
export const stopAll = async (): Promise<void> => {
  await Promise.all([...active].map((launcher) => launcher.close()));
};

export class Launcher {
  private readonly apps = new Set<App>();
  /** Another check can run at the same time, and its apps must not be stopped by this one. */
  private readonly id = `${process.pid}-${++launchers}`;
  private readonly jobs = WINDOWS ? (shared ??= Jobs.open()) : undefined;

  private isClosing = false;
  private grace = GRACE_MS;
  /** The longest time that the app needed to stop by itself. */
  private slowest = 0;

  constructor(private readonly command: string, private readonly dir: string) {
    active.add(this);
  }

  /** Start the app. Two apps that run at the same time need another `slot`. */
  async start(env: Env, slot = 0): Promise<App> {
    const marker = `${this.id}-${slot}`;
    const jobs = await this.jobs;
    // After Ctrl+C, the check goes on for a moment.
    if (this.isClosing) throw new SetupError("The check was interrupted");
    const [child, stopTree] = await this.spawn({ ...env, [MARKER]: marker }, marker, jobs);
    let ended: { code: number | null } | undefined;
    let [reads, isClosed] = [0, false];
    // The system does not keep the order between the two, so they are not mixed.
    const kept = [child.stdout!, child.stderr!].map((stream) => {
      const decoder = new StringDecoder("utf8");
      const text = { first: "", last: "" };
      stream.on("data", (chunk: Buffer) => {
        reads++;
        const more = decoder.write(chunk);
        if (text.first.length < MOST_OUTPUT) text.first += more;
        else text.last = (text.last + more).slice(-MOST_OUTPUT);
      });
      return text;
    });
    const closed = new Promise<void>((resolve) =>
      child.once("close", () => {
        isClosed = true;
        resolve();
      }),
    );
    /** The last output can come after the end. A program that is still running keeps "close" from coming, so quiet is enough. */
    const quiet = async (): Promise<void> => {
      for (let [rounds, before] = [0, reads]; !isClosed && rounds < 6; rounds = reads === before ? rounds + 1 : 0, before = reads) await sleep(50);
    };
    child.once("error", (error) => {
      kept[1]!.last += `${error.message}\n`;
      ended = { code: null };
    });
    child.once("exit", (code) => void quiet().then(() => (ended ??= { code })));
    let stopping: Promise<void> | undefined;
    const app: App = {
      output: () => kept.map(({ first, last }) => first + last).filter(Boolean).join("\n"),
      ended: () => ended,
      stop: () =>
        (stopping ??= stopTree()
          .then(() => Promise.race([closed, sleep(1000)]))
          .then(() => {
            for (const stream of [child.stdout, child.stderr]) stream?.destroy();
            this.apps.delete(app);
          })),
    };
    this.apps.add(app);
    return app;
  }

  private async spawn(env: Env, marker: string, jobs: Jobs | undefined): Promise<[ChildProcess, () => Promise<void>]> {
    if (jobs) {
      const gate = spawn(process.execPath, [fileURLToPath(new URL("gate.js", import.meta.url))], { cwd: this.dir, stdio: ["ignore", "pipe", "pipe", "ipc"], windowsHide: true });
      const pid = gate.pid;
      if (pid !== undefined && (await jobs.ask(`hold ${pid}`))) {
        gate.send({ command: this.command, env });
        return [gate, async () => void (await jobs.ask(`stop ${pid}`))];
      }
      gate.on("error", () => {}).kill();
    }
    // On Linux and macOS, "detached" makes a process group with this program and what it starts.
    const child = spawn(this.command, { shell: true, cwd: this.dir, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, detached: !WINDOWS });
    const { pid } = child;
    if (pid === undefined) {
      const error = await new Promise<Error>((resolve) => child.once("error", resolve));
      throw new SetupError(`Could not start a shell for the app: ${error.message}`);
    }
    return [child, () => (WINDOWS ? stopWithTaskkill(pid) : this.stopGroup(pid, marker))];
  }

  private async stopGroup(pid: number, marker: string): Promise<void> {
    const began = Date.now();
    if (await stopGroup(pid, marker, this.isClosing ? SHORT_GRACE_MS : this.grace)) this.slowest = Math.max(this.slowest, Date.now() - began);
    // Some apps never stop by themselves. Waiting that long after every start would take minutes.
    else this.grace = Math.min(this.grace, Math.max(SHORT_GRACE_MS, this.slowest * 3));
  }

  /** Without Windows jobs, a program that outlives the app is not found. */
  async isCertain(): Promise<boolean> {
    return !WINDOWS || (await this.jobs) !== undefined;
  }

  /** Stop what is still running. */
  async close(): Promise<void> {
    this.isClosing = true;
    await Promise.all([...this.apps].map((app) => app.stop()));
    active.delete(this);
    if (active.size) return;
    shared = undefined;
    (await this.jobs)?.close();
  }
}

/** Without jobs, children of a program that has already ended are not found. */
async function stopWithTaskkill(pid: number): Promise<void> {
  await execute("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true }).catch(() => {});
}

function signal(pid: number, name: NodeJS.Signals | 0): boolean {
  try {
    return process.kill(pid, name);
  } catch {
    return false;
  }
}

/** Whether everything stopped by itself. An app that is stopped by force can leave a lock behind, and then refuse to start again. */
async function stopGroup(pid: number, marker: string, grace: number): Promise<boolean> {
  // A negative number means the whole group.
  const targets = [-pid, ...(await marked(marker))];
  for (const target of targets) signal(target, "SIGTERM");
  const isRunning = (): boolean => targets.some((target) => signal(target, 0));
  for (const end = Date.now() + grace; Date.now() < end && isRunning(); ) await sleep(20);
  const isSoft = !isRunning();
  for (const target of [-pid, ...(await marked(marker))]) signal(target, "SIGKILL");
  return isSoft;
}

/** Programs with this marker in their settings, also those that left the group. */
async function marked(marker: string): Promise<number[]> {
  const text = `${MARKER}=${marker}`;
  if (existsSync("/proc/self/environ")) {
    return readdirSync("/proc").flatMap((pid) => {
      try {
        return /^\d+$/.test(pid) && readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").includes(text) ? [Number(pid)] : [];
      } catch {
        // Of another user, or it has just ended.
        return [];
      }
    });
  }
  const { stdout } = await execute("ps", ["axeww", "-o", "pid=,command="], { maxBuffer: 1 << 28 }).catch(() => ({ stdout: "" }));
  return stdout.split("\n").flatMap((line) => (line.split(" ").includes(text) ? [Number.parseInt(line, 10)] : []));
}

/** Windows jobs, through one PowerShell that stays open. If this program is killed, Windows closes them. */
class Jobs {
  private readonly waiting: ((done: boolean) => void)[] = [];

  private constructor(private readonly shell: ChildProcess) {
    let rest = "";
    shell.stdout!.on("data", (chunk: Buffer) => {
      const lines = (rest + chunk).split(/\r?\n/);
      rest = lines.pop()!;
      for (const line of lines) this.waiting.shift()?.(line.endsWith("True"));
    });
    const failed = (): void => this.waiting.splice(0).forEach((answer) => answer(false));
    shell.on("error", failed);
    shell.on("close", failed);
    shell.stdin!.on("error", failed);
  }

  /** `undefined` where company rules do not allow it. */
  static async open(): Promise<Jobs | undefined> {
    const script = fileURLToPath(new URL("../windows/job.ps1", import.meta.url));
    const jobs = new Jobs(spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true }));
    const ready = await jobs.answer();
    return ready ? jobs : undefined;
  }

  private answer(): Promise<boolean> {
    return this.shell.exitCode === null ? new Promise((resolve) => this.waiting.push(resolve)) : Promise.resolve(false);
  }

  ask(request: string): Promise<boolean> {
    const answer = this.answer();
    this.shell.stdin!.write(`${request}\n`);
    return answer;
  }

  close(): void {
    this.shell.stdin!.end();
  }
}
