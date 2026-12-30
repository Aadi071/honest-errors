#!/usr/bin/env node
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { isPercentage } from "./config.js";
import { currentPullRequest, publish } from "./github.js";
import { stopAll } from "./launch.js";
import { FORMATS, markdown, passed, text, type Format } from "./report.js";
import { check } from "./run.js";
import { SetupError, type Mistake } from "./types.js";

const HELP = `Usage:
  honest-errors [options] -- <command that starts your app>
  honest-errors [options]             with "start" in honest-errors.config.json

Breaks one setting (environment variable) at a time, starts your app, and checks
whether the error names that setting.

The app has started when:
  -u, --url <address>    this address answers: http, https or tcp
  -l, --line <text>      it prints this text
                         With neither, the command has to end with code 0

Options:
  -e, --env-file <file>  settings for a normal start. Use test settings only
  -s, --setting <name>   only check this setting. Can be given several times
  -o, --only <mistake>   only this mistake: missing, empty, "wrong type" or
                         "nothing listening". Can be given several times
  -b, --base <ref>       only settings that are new since this branch, tag or commit
  -m, --min <score>      lowest score that is accepted. Default: 100
  -t, --seconds <n>      time limit for each start
  -j, --jobs <n>         starts at the same time, for apps without a fixed port. Default: 1
  -d, --dir <folder>     folder of the app. Default: the current one
  -p, --plugin <file>    more kinds of mistakes. Can be given several times
  -f, --format <name>    text (default), json, or github (job summary and comment)
  -h, --help             show this help
  -v, --version          show the version

Exit codes:
  0  the score is high enough
  1  the score is too low
  2  the check could not finish, for example because the app does not start

Your app really runs, many times. Do not use settings of the real app.`;

async function load(file: string): Promise<Mistake[]> {
  let given: unknown;
  try {
    given = ((await import(pathToFileURL(path.resolve(file)).href)) as { default?: unknown }).default;
  } catch (error) {
    throw new SetupError(`Could not load the plugin ${file}: ${(error as Error).message}`);
  }
  const plugins = [given].flat() as Partial<Mistake>[];
  const right = plugins.every((one) => typeof one?.name === "string" && [one.appliesTo, one.break, one.clues].every((part) => typeof part === "function"));
  if (!right) throw new SetupError(`${file} is not a plugin. Its default export needs "name", "appliesTo", "break" and "clues"`);
  return plugins as Mistake[];
}

/** The words after `--` as one command for the shell. A single one can already be a whole command. */
function commandOf(words: string[]): string | undefined {
  if (words.length < 2) return words[0];
  const quote = (word: string): string => {
    if (/^[\w@%+=:,./\\-]+$/.test(word) && (process.platform === "win32" || !word.includes("\\"))) return word;
    return process.platform === "win32" ? `"${word.replaceAll('"', '\\"')}"` : `'${word.replaceAll("'", "'\\''")}'`;
  };
  return words.map(quote).join(" ");
}

function numberOf(name: string, value: string | undefined, right: (n: number) => boolean): number | undefined {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (value.trim() === "" || !right(n)) throw new SetupError(`--${name} cannot be "${value}"`);
  return n;
}

/** Tell people how long it takes. The result itself goes to standard output. */
function progress(): (text: string, done: number, all: number) => void {
  const { stderr } = process;
  const began = Date.now();
  let told = false;
  return (text, done, all) => {
    if (stderr.isTTY) {
      stderr.write(`\r\x1b[2K${done === all ? "" : `${done} of ${all}  ${text}`.slice(0, (stderr.columns || 80) - 1)}`);
    } else if (done >= 1 && !told) {
      told = true;
      stderr.write(`${all} mistakes to try, one start each. About ${Math.ceil((((Date.now() - began) / (done + 1)) * all) / 60_000)} min\n`);
    }
  };
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      url: { type: "string", short: "u" },
      line: { type: "string", short: "l" },
      "env-file": { type: "string", short: "e" },
      setting: { type: "string", short: "s", multiple: true },
      only: { type: "string", short: "o", multiple: true },
      base: { type: "string", short: "b" },
      min: { type: "string", short: "m" },
      seconds: { type: "string", short: "t" },
      jobs: { type: "string", short: "j" },
      dir: { type: "string", short: "d", default: process.cwd() },
      plugin: { type: "string", short: "p", multiple: true, default: [] },
      format: { type: "string", short: "f", default: "text" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
  });
  if (values.help) {
    console.log(HELP);
    return 0;
  }
  if (values.version) {
    const manifest = readFileSync(new URL("../package.json", import.meta.url), "utf8");
    console.log((JSON.parse(manifest) as { version: string }).version);
    return 0;
  }
  const format = values.format as Format;
  if (!FORMATS.includes(format)) throw new SetupError(`Unknown format: ${format}`);
  if (values.url && values.line) throw new SetupError("Use --url or --line, not both");
  const [command, min] = [commandOf(positionals), numberOf("min", values.min, isPercentage)];
  const [seconds, jobs] = [numberOf("seconds", values.seconds, (n) => n > 0), numberOf("jobs", values.jobs, (n) => Number.isInteger(n) && n > 0)];
  const pullRequest = format === "github" ? currentPullRequest() : undefined;
  try {
    const report = await check({
      dir: values.dir,
      plugins: (await Promise.all(values.plugin.map(load))).flat(),
      onProgress: progress(),
      ready: { ...(values.url && { url: values.url }), ...(values.line && { line: values.line }) },
      ...(command !== undefined && { command }),
      ...(values["env-file"] !== undefined && { envFile: values["env-file"] }),
      ...(values.setting && { settings: values.setting }),
      ...(values.only && { only: values.only }),
      ...(values.base !== undefined && { base: values.base }),
      ...(min !== undefined && { min }),
      ...(seconds !== undefined && { seconds }),
      ...(jobs !== undefined && { jobs }),
    });
    const good = passed(report);
    console.log(format === "json" ? JSON.stringify(report, null, 2) : text(report));
    if (format === "github") await publish(markdown(report), !good, pullRequest);
    if (report.unsure.length && !report.results.length && !report.startsWithout.length) return 2;
    return good ? 0 : 1;
  } catch (error) {
    // An older comment would now be wrong, so it must say that this check failed.
    if (format === "github" && error instanceof SetupError) {
      await publish("### honest-errors\n\nThe check could not finish, so nothing is known about the messages. The log of this job has the reason.", false, pullRequest);
    }
    throw error;
  }
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.once(signal, () => void stopAll().finally(() => process.exit(2)));
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    const expected = error instanceof SetupError || String((error as { code?: string }).code).startsWith("ERR_PARSE_ARGS");
    if (process.stderr.isTTY) process.stderr.write("\r\x1b[2K");
    console.error(`honest-errors: ${expected ? (error as Error).message : ((error as Error).stack ?? String(error))}`);
    process.exitCode = 2;
  },
);
