import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseEnv } from "node:util";
import { CONFIG_FILE, parseConfig } from "./config.js";
import { commitOf, readCommit, readFolder } from "./git.js";
import { Judge, type Run } from "./judge.js";
import { Launcher } from "./launch.js";
import { MISTAKES } from "./mistakes.js";
import { isSkipped, isWanted, Names, type Place } from "./settings.js";
import { start, type Ready, type Start } from "./start.js";
import { SetupError, VERDICTS, type About, type Env, type Mistake, type Report, type Result, type Setting } from "./types.js";
import { masker, prefixOf } from "./values.js";

export interface Options {
  /** The folder of the app. */
  dir: string;
  /** The command that starts it. This and the next ones win over the config file. */
  command?: string;
  ready?: Ready;
  /** Time limit for each start. Default: 30 for the first one, and then what the app needs. */
  seconds?: number;
  /** File with settings for a normal start. */
  envFile?: string;
  /** Only these mistakes. */
  only?: string[];
  /** Only these settings. */
  settings?: string[];
  /** Only settings that are new since this commit. */
  base?: string;
  plugins?: Mistake[];
  /** Starts at the same time. Only for apps that do not use a fixed port. */
  jobs?: number;
  min?: number;
  /** What happens, for people who wait. */
  onProgress?: (text: string, done: number, all: number) => void;
}

const FIRST_LIMIT = 30;
const LEAST_LIMIT = 10;

export async function check(options: Options): Promise<Report> {
  const dir = path.resolve(options.dir);
  if (!existsSync(dir)) throw new SetupError(`There is no folder ${dir}`);
  const config = parseConfig(readIfThere(path.join(dir, CONFIG_FILE)));
  const command = options.command ?? config.start;
  if (!command) throw new SetupError(`Say how to start the app, for example: honest-errors -- npm start\nOr set "start" in ${CONFIG_FILE}`);
  const ready: Ready = options.ready?.url || options.ready?.line ? options.ready : config.ready;
  if (ready.url && !/^(https?:\/\/[^/]|tcp:\/\/[^/]+:\d+)/.test(ready.url)) throw new SetupError(`Not an address: ${ready.url}. Use http://, https:// or tcp:// with a port`);
  const jobs = options.jobs ?? 1;
  if (jobs > 1 && ready.url) throw new SetupError("With an address, only one start at a time is possible, because all of them would use the same port. Leave out --jobs");

  const mistakes = [...MISTAKES, ...(options.plugins ?? [])];
  for (const name of [...(options.only ?? []), ...config.optional.flatMap((one) => one.mistakes ?? [])]) {
    if (!mistakes.some((mistake) => mistake.name === name)) throw new SetupError(`Unknown mistake "${name}". Known: ${mistakes.map((mistake) => mistake.name).join(", ")}`);
  }

  const envFile = options.envFile ?? config.envFile;
  const healthy = environment(dir, envFile);
  const own = ownFiles(dir, command, healthy.env.NODE_ENV);
  const known = { ...own.above, ...own.values };
  const names = await findNames(dir, Object.keys({ ...own.values, ...healthy.file }));
  // Every value stays hidden, also those of settings that are not checked this time.
  const hidden = [...names.keys()].flatMap((name) => [healthy.env[name], known[name]].flatMap((value): [string, string][] => (value ? [[name, value]] : [])));
  const mask = masker(hidden, Object.entries(healthy.env));
  const about: About = { ...(ready.url && { url: ready.url }), prefix: prefixOf([...names.keys()].filter((name) => healthy.env[name] ?? known[name])) };
  const notes: string[] = [];
  for (const name of new Set(config.optional.map((one) => one.name))) {
    if (!names.has(name)) notes.push(`${name} is listed in "optional", but was not found in the example file, the code or the file with settings`);
  }
  let base: string | undefined;
  if (options.base !== undefined) {
    base = await commitOf(dir, options.base);
    const before = new Names();
    await readCommit(dir, base, isWanted, before.read);
    for (const name of before.all().keys()) names.delete(name);
  }
  const [settings, unset]: [Setting[], string[]] = [[], []];
  for (const [name, place] of names) {
    if (options.settings && !options.settings.includes(name)) continue;
    const value = healthy.env[name] ?? known[name];
    if (value) settings.push({ name, value, ...place });
    else unset.push(name);
  }
  for (const name of options.settings ?? []) {
    if (!names.has(name)) throw new SetupError(`${name} is not a setting of this app${base ? ", or it is not new" : ""}. It is not in the example file, the code or the file with settings`);
  }
  if (!settings.length && !base) {
    throw new SetupError(
      unset.length
        ? `None of the ${unset.length} settings has a value, so there is nothing to break: ${unset.join(", ")}\nGive a file with values for a normal start: --env-file .env.test`
        : "No settings found. They are read from .env, .env.example, the code and the file given with --env-file",
    );
  }

  const optional = config.optional.filter(({ name }) => settings.some((setting) => setting.name === name));
  const isOptional = (setting: Setting, mistake: Mistake): boolean => optional.some((one) => one.name === setting.name && (one.mistakes?.includes(mistake.name) ?? true));
  // The app can fill in a missing one from its own file. It does not do that for an empty one, so that is tried too.
  const isWantedMistake = ({ name }: Setting, mistake: Mistake): boolean =>
    !options.only || options.only.includes(mistake.name) || (mistake.name === "empty" && options.only.includes("missing") && known[name] !== undefined);
  const all = settings.flatMap((setting) =>
    mistakes
      .filter((mistake) => isWantedMistake(setting, mistake) && !isOptional(setting, mistake) && mistake.appliesTo(setting, about))
      .map((mistake) => ({ setting, mistake })),
  );
  const unsure: Report["unsure"] = [];
  const fromOwn = (name: string): string => `The app can read it from ${own.files.filter(({ values }) => values[name] !== undefined).map(({ file }) => file).join(" or ")} by itself, so `;
  const isPossible = ({ name }: Setting, mistake: Mistake): boolean => mistake.name !== "missing" || healthy.env[name] !== undefined;
  for (const { setting, mistake } of all) if (!isPossible(setting, mistake)) unsure.push({ setting: setting.name, mistake: mistake.name, reason: `${fromOwn(setting.name)}it cannot be missing` });
  const plan = all.filter(({ setting, mistake }) => isPossible(setting, mistake));

  const finish = (part: Partial<Report>): Report => ({
    score: null,
    min: options.min ?? config.min ?? 100,
    counts: Object.fromEntries(VERDICTS.map((verdict) => [verdict, 0])) as Report["counts"],
    results: [],
    unsure,
    optional: optional.map(({ name, mistakes, reason }) => ({ setting: name, mistakes: mistakes ?? [], reason })),
    startsWithout: [],
    unset: unset.sort(),
    starts: 0,
    ...(base && { base }),
    notes,
    ...part,
  });
  if (!plan.length) return finish({});

  const launcher = new Launcher(command, dir);
  // Only plugins make files.
  const folder = options.plugins?.length ? mkdtempSync(path.join(tmpdir(), "honest-errors-")) : "";
  try {
    const seconds = options.seconds ?? config.ready.seconds;
    const progress = options.onProgress ?? (() => {});
    progress("Starting the app with its normal settings", 0, plan.length);
    const first = await start(launcher, healthy.env, ready, seconds ?? FIRST_LIMIT);
    if (first.outcome !== "started") throw new SetupError(mask(notHealthy(first, ready)));
    const limit = seconds ?? Math.max(LEAST_LIMIT, first.seconds * 3);

    const runs: Run[] = [];
    let [next, done] = [0, 0];
    const attempt = async ({ setting, mistake }: (typeof plan)[number], slot: number): Promise<Run> => {
      progress(`${setting.name} ${mistake.name}`, done, plan.length);
      const env = broken(healthy.env, setting, mistake, folder);
      return { setting, mistake, broken: env[setting.name], start: await start(launcher, env, ready, limit, slot) };
    };
    const work = async (slot: number): Promise<void> => {
      while (next < plan.length) {
        const i = next++;
        runs[i] = await attempt(plan[i]!, slot);
        done++;
      }
    };
    await Promise.all(Array.from({ length: Math.min(jobs, plan.length) }, (_, slot) => work(slot)));

    // An app that starts can print an error by chance, such as a lost connection. It only counts when it comes again.
    const early = new Judge([first.output], runs, about.prefix).all();
    let again = 0;
    for (const [i, run] of runs.entries()) {
      if (run.start.outcome !== "started" || early[i]!.verdict !== "vague") continue;
      again++;
      const second = await attempt(run, 0);
      if (second.start.outcome === "started" && new Judge([first.output], [second], about.prefix).all()[0]!.verdict === "silent") runs[i] = second;
    }

    // If it no longer starts, something else went wrong in between, and the results mean nothing.
    progress("Starting the app with its normal settings again", done, plan.length);
    const last = await start(launcher, healthy.env, ready, Math.max(limit, seconds ?? FIRST_LIMIT));
    if (last.outcome !== "started") throw new SetupError(mask(`The app started normally before the check, but not after it. So the results cannot be trusted.\n${notHealthy(last, ready)}`));

    const judged = new Judge([first.output, last.output], runs, about.prefix).all();
    const hadNoEffect = runs.map(({ start: { status } }, i) => judged[i]!.verdict === "silent" && !isOtherAnswer(status, first, last));
    // Some apps also fill in an empty one from their file. When any empty one from there has an effect, this app does not.
    const empties = runs.flatMap(({ setting, mistake }, i) => (mistake.name === "empty" && known[setting.name] !== undefined ? [hadNoEffect[i]] : []));
    const fillsEmpty = empties.every(Boolean);
    // Some apps let their file win over the environment. Then nothing was broken.
    const others = runs.flatMap(({ setting, mistake }, i) => (known[setting.name] !== undefined && mistake.name !== "missing" ? [hadNoEffect[i]] : []));
    const fileWins = others.length > 1 && others.every(Boolean);
    const certain = runs.filter(({ setting, mistake, start: { outcome } }) => {
      const reason =
        outcome === "taken"
          ? "Another program used the port"
          : outcome === "stuck" && ready.url && new URL(ready.url).port === setting.value
            ? `It is the port of ${ready.url}, so the app may have started on another one`
            : outcome === "started" && known[setting.name] !== undefined && (mistake.name === "missing" || (mistake.name === "empty" && fillsEmpty))
              ? `${fromOwn(setting.name)}perhaps it was not ${mistake.name}`
              : fileWins && known[setting.name] !== undefined
                ? `${fromOwn(setting.name)}perhaps that file wins over the environment, and nothing was broken`
                : undefined;
      if (reason) unsure.push({ setting: setting.name, mistake: mistake.name, reason });
      return !reason;
    });
    const judgements = new Judge([first.output, last.output], certain, about.prefix).all();
    const startsWithout: string[] = [];
    const results = certain.flatMap(({ setting: { name, file, line }, mistake, start: { outcome, status } }, i): Result[] => {
      const { verdict, message, reason: why } = judgements[i]!;
      const isOther = verdict === "silent" && isOtherAnswer(status, first, last);
      if (verdict === "silent" && mistake.name === "missing" && !isOther) {
        startsWithout.push(name);
        return [];
      }
      const reason = isOther ? `The app starts and says nothing, but ${ready.url} answers with status ${status} instead of ${last.status}` : why;
      return [{ setting: name, mistake: mistake.name, verdict, started: outcome === "started", message: message && mask(message), reason: mask(reason), ...(file && { file, line: line! }) }];
    });
    results.sort((a, b) => VERDICTS.indexOf(a.verdict) - VERDICTS.indexOf(b.verdict));
    const report = finish({ results, startsWithout: startsWithout.sort(), starts: runs.length + again + 2 });
    for (const { verdict } of results) report.counts[verdict]++;
    // An app that says nothing has no message to judge. Rounded down, so that 100 means all of them.
    const spoken = results.length - report.counts.silent;
    if (spoken) report.score = Math.floor(((report.counts.clear + report.counts.partly / 2) / spoken) * 100);
    if (!(await launcher.isCertain())) notes.push("PowerShell scripts are not allowed here. So a program that the app started, and that outlives it, may still be running");
    return report;
  } finally {
    await launcher.close();
    if (folder) rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

/** Whether the address gives another kind of answer than in both normal starts, such as 404 instead of 200. */
const isOtherAnswer = (status: number | undefined, first: Start, last: Start): boolean => {
  const [now, before, after] = [status, first.status, last.status].map((one) => Math.floor((one ?? 0) / 100));
  return before === after && now !== before;
};

const readIfThere = (file: string): string | undefined => (existsSync(file) ? readFileSync(file, "utf8") : undefined);
const values = (text: string): Env => parseEnv(text.replace(/^\uFEFF/, "")) as Env;

/** The settings of a normal start. */
function environment(dir: string, envFile: string | undefined): { env: Env; file: Env } {
  if (envFile !== undefined && /prod/i.test(path.basename(envFile))) throw new SetupError(`${envFile} looks like the settings of the real app. The app is started many times with broken settings, so use test settings`);
  const text = envFile === undefined ? "" : readIfThere(path.resolve(dir, envFile));
  if (text === undefined) throw new SetupError(`There is no file ${envFile}`);
  const [file, env] = [values(text), {} as Env];
  for (const [name, value] of Object.entries(process.env)) if (value !== undefined) env[name] = value;
  return { env: { ...env, ...file }, file };
}

/** The folders above, up to the one with the Git repo. Without Git, only the next one. */
function foldersAbove(dir: string): string[] {
  const all: string[] = [];
  for (let at = dir; !existsSync(path.join(at, ".git")); ) {
    const next = path.dirname(at);
    if (next === at) return all.slice(0, 1);
    all.push((at = next));
  }
  return all;
}

/** Files that many apps read by themselves. Their values are used when the environment has none. Those in the folders `above` can have settings of other apps too. */
function ownFiles(dir: string, command: string, mode = "development"): { files: { file: string; values: Env }[]; values: Env; above: Env } {
  if (mode === "production" && existsSync(path.join(dir, ".env.production"))) throw new SetupError("NODE_ENV is production, so the app can read .env.production by itself. Use test settings");
  const given = [...command.matchAll(/--env-file(?:-if-exists)?[= ]([^\s"']+)/g)].map((match) => match[1]!);
  const usual = [".env", `.env.${mode}`, ".env.local", `.env.${mode}.local`];
  const readAll = (folder: string, names: string[]): { file: string; values: Env }[] =>
    [...new Set(names)].flatMap((name) => {
      const text = readIfThere(path.join(folder, name));
      return text === undefined ? [] : [{ file: path.relative(dir, path.join(folder, name)).replaceAll("\\", "/"), values: values(text) }];
    });
  const here = readAll(dir, [...usual, ...given]);
  // The nearest one comes last, and wins.
  const above = foldersAbove(dir).reverse().flatMap((folder) => readAll(folder, usual));
  const join = (files: { values: Env }[]): Env => Object.assign({}, ...files.map((one) => one.values)) as Env;
  return { files: [...here, ...above], values: join(here), above: join(above) };
}

async function findNames(dir: string, inFiles: string[]): Promise<Map<string, Place | undefined>> {
  const names = new Names();
  await readFolder(dir, isWanted, isSkipped, names.read);
  const all = names.all();
  // Somebody wrote it in a file with settings, so it is one, even if the code reads it in a way that is not known here.
  return new Map([...names.others(inFiles).map((name) => [name, undefined] as const), ...all]);
}

/** Exactly one setting may differ. Otherwise, a result says nothing about that setting. */
function broken(healthy: Env, setting: Setting, mistake: Mistake, folder: string): Env {
  const env = mistake.break({ ...healthy }, setting, folder);
  const changed = [...new Set([...Object.keys(healthy), ...Object.keys(env)])].filter((name) => healthy[name] !== env[name]);
  if (changed.length !== 1 || changed[0] !== setting.name) throw new SetupError(`"${mistake.name}" must change ${setting.name} and nothing else. It changed: ${changed.join(", ") || "nothing"}`);
  return env;
}

function notHealthy({ outcome, output, code, seconds, status }: Start, { url, line }: Ready): string {
  const tail = output.trimEnd().split("\n").slice(-15).map((text) => `  ${text}`).join("\n");
  const waited = `${Math.round(seconds)} seconds`;
  const problem =
    outcome === "taken"
      ? "The app cannot start, because its port is in use."
      : outcome === "stuck"
        ? url
          ? `The app does not start with its normal settings: ${url} ${status === undefined ? "did not answer" : `answered with status ${status}`} within ${waited}.`
          : line !== undefined
            ? `The app does not start with its normal settings: it did not print "${line}" within ${waited}.`
            : `The command was still running after ${waited}. If it is a server, say how to see that it is ready: --url http://localhost:3000 or --line "listening on".`
        : `The app does not start with its normal settings. It ended with code ${code ?? "unknown"}.`;
  return `${problem} Nothing was checked.${tail ? `\nIts last output:\n${tail}` : "\nIt printed nothing."}`;
}
