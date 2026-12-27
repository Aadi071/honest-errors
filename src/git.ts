import { execFile, spawn } from "node:child_process";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { SetupError } from "./types.js";

const execute = promisify(execFile);
const LARGEST = 1_000_000;
const AT_ONCE = 64;

/** `undefined` when Git fails, or is not there. */
async function git(dir: string, ...args: string[]): Promise<string | undefined> {
  try {
    const { stdout } = await execute("git", args, { cwd: dir, maxBuffer: 1 << 30, windowsHide: true, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } });
    return stdout;
  } catch {
    return undefined;
  }
}

const list = (output: string): string[] => [...new Set(output.split("\0").filter(Boolean))];

/** Hand over the text of each file in a folder. Files that Git ignores are left out. Without Git, folders that are `skipped` are. */
export async function readFolder(dir: string, wanted: (file: string) => boolean, skipped: (folder: string) => boolean, use: (file: string, text: string) => void): Promise<void> {
  const known = await git(dir, "ls-files", "-z", "--cached", "--others", "--exclude-standard");
  const files = (known === undefined ? await walk(dir, skipped) : list(known)).filter(wanted);
  for (let i = 0; i < files.length; i += AT_ONCE) {
    const part = files.slice(i, i + AT_ONCE);
    const texts = await Promise.all(part.map((file) => read(path.join(dir, file))));
    part.forEach((file, j) => texts[j] !== undefined && use(file, texts[j]));
  }
}

async function walk(dir: string, skipped: (folder: string) => boolean, below = ""): Promise<string[]> {
  // A folder inside can belong to somebody else.
  const entries = await readdir(path.join(dir, below), { withFileTypes: true }).catch((error: unknown) => {
    if (below) return [];
    throw error;
  });
  const parts = entries.map((entry) => {
    const file = below + entry.name;
    if (entry.isFile()) return [file];
    return entry.isDirectory() && !entry.name.startsWith(".") && !skipped(file) ? walk(dir, skipped, `${file}/`) : [];
  });
  return (await Promise.all(parts)).flat();
}

async function read(file: string): Promise<string | undefined> {
  try {
    const { size } = await stat(file);
    return size > LARGEST ? undefined : await readFile(file, "utf8");
  } catch {
    // Deleted but not yet committed, or a submodule.
    return undefined;
  }
}

/** The commit behind a name. In the shallow clone of a CI job, it is fetched. */
export async function commitOf(dir: string, ref: string): Promise<string> {
  const find = async (name: string): Promise<string | undefined> => (await git(dir, "rev-parse", "--verify", "--quiet", "--end-of-options", `${name}^{commit}`))?.trim();
  const known = (await find(ref)) || (await find(`origin/${ref}`));
  if (known) return known;
  if (/^[0-9a-f]{40}$/.test(ref) && (await git(dir, "fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--depth=1", "origin", ref)) !== undefined) return ref;
  throw new SetupError(`Git does not know "${ref}". In GitHub Actions, set "fetch-depth: 0" on actions/checkout.`);
}

/** The same as `readFolder`, for how the folder was at a commit. */
export async function readCommit(dir: string, commit: string, wanted: (file: string) => boolean, use: (file: string, text: string) => void): Promise<void> {
  const entries = list((await git(dir, "ls-tree", "-r", "-z", commit)) ?? "").flatMap((line) => {
    const [, blob, file] = /^100\d+ blob (\w+)\t(.*)$/s.exec(line) ?? [];
    return blob && wanted(file!) ? [{ file: file!, blob }] : [];
  });
  const output = await new Promise<Buffer>((resolve, reject) => {
    const child = spawn("git", ["cat-file", "--batch", "--buffer"], { cwd: dir, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.on("error", reject);
    child.on("close", () => resolve(Buffer.concat(chunks)));
    child.stdin.on("error", () => {});
    child.stdin.end(entries.map(({ blob }) => `${blob}\n`).join(""));
  });
  let at = 0;
  for (const { file } of entries) {
    const end = output.indexOf(10, at);
    const size = Number(/ blob (\d+)$/.exec(output.toString("latin1", at, Math.max(at, end)))?.[1]);
    if (Number.isNaN(size)) throw new SetupError(`Git could not read ${file}`);
    at = end + size + 2;
    if (size <= LARGEST) use(file, output.toString("utf8", end + 1, end + 1 + size));
  }
}
