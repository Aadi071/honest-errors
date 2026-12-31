import type { Start } from "./start.js";
import type { Mistake, Setting, Verdict } from "./types.js";
import { parts, shortName, whole } from "./values.js";

export interface Run {
  setting: Setting;
  mistake: Mistake;
  /** The value in this run. `undefined` when it was missing. */
  broken: string | undefined;
  start: Start;
}

export interface Judgement {
  verdict: Verdict;
  message: string | null;
  reason: string;
}

interface Said {
  /** What the app says. */
  lines: string[];
  /** Stack traces, and the code that they show. */
  trace: string[];
}

/** Parts of a log line that repeat what its message says. */
const LOG_DETAIL = /^(type|name|code|errno|syscall|address|port|level|time|timestamp|pid|hostname): \S+$/;

/** A log line in JSON becomes one line for each text in it, so that a stack trace in it is found too. */
function unfold(line: string): string[] {
  if (!/^\s*\{.*\}\s*$/.test(line)) return [line];
  try {
    const flat = (value: unknown, key: string): string[] =>
      typeof value === "object" && value !== null
        ? Object.entries(value).flatMap(([name, inner]) => (LOG_DETAIL.test(`${name}: ${String(inner)}`) ? [] : flat(inner, Array.isArray(value) ? key : name)))
        : String(value).split("\n").map((text, i) => (i || !key ? text : `${key}: ${text}`));
    return flat(JSON.parse(line), "");
  } catch {
    return [line];
  }
}

const FRAME = /^\s+at\s|^\s*\.{3} \d+ more|^\s*#\d+\s|^\s+from .+:\d+:in |^\s*\d+: \S+::|^\s*\|?\s*[\^~]+(\s*[\^~-]+)*\s*$|^\s*>?\s*\d+\s*[|│]|^Node\.js v\d|^exit status \d+$|^(\w+:\s+)?Traceback \(most recent|^Stack trace:$|^stack backtrace:$/;

/** Details that Node prints below an error. The message above has them too. */
const DETAIL = /^\s+\[?(errno|code|syscall|address|port|hostname|path|spawnargs|generatedMessage)\]?: .*,?$|^\s*[{}[\]],?\s*$/;

/** Python puts "|" before each line of an exception group, and draws a line between the errors in it. */
function ungroup(lines: string[]): string[] {
  let inside = false;
  return lines.map((line) => {
    if (/\+ Exception Group Traceback \(most recent call last\):$/.test(line)) {
      inside = true;
      return "Traceback (most recent call last):";
    }
    if (!inside) return line;
    if (/^\s+\+[+-]+( (\d+|\.{3}) -+)?$/.test(line)) return "";
    const text = /^\s+\|(?: (.*))?$/.exec(line);
    inside = text !== null;
    return text ? (text[1] ?? "") : line;
  });
}

/** The title of the box that Rich draws around a stack trace. It can be inside another box. */
const BOX = /[╭┌+][─-]+ Traceback \(most recent call last\) [─-]+[╮┐+]/;

/** The errors for which Ruby shows the code, below the message and an empty line. */
const RUBY = /\((NameError|NoMethodError|TypeError|ArgumentError)\)$/;

/** Tell what the app says from where it happened. */
export function read(output: string): Said {
  const said: Said = { lines: [], trace: [] };
  const all = ungroup(output.split(/\r?\n/).flatMap(unfold));
  let ruby = false;
  for (let i = 0; i < all.length; i++) {
    const line = all[i]!;
    ruby ||= RUBY.test(line);
    const drop = (until: number): void => {
      said.trace.push(...all.slice(i, until));
      i = until - 1;
    };
    const box = line.search(BOX);
    if (box >= 0) {
      let end = i + 1;
      while (end < all.length && /[│|]/.test(all[end]![box] ?? "")) end++;
      drop(/^[╰└+][─-]/.test(all[end]?.slice(box) ?? "") ? end + 1 : end);
    } else if (/^\s*File ".*", line \d+/.test(line)) {
      // Python shows the code below each place. The error itself is further to the left.
      const indent = /^\s*/.exec(line)![0].length;
      let end = i + 1;
      while (end < all.length && /^\s*/.exec(all[end]!)![0].length > indent) end++;
      drop(end);
    } else if (/^(file:\/\/|\/|[A-Za-z]:\\|node:|\.{0,2}\/|[\w.-]+[\\/]).*:\d+$/.test(line)) {
      // Node shows the code between the place and a line with "^".
      const end = all.slice(i, i + 8).findIndex((next) => /^\s*\^+\s*$/.test(next));
      drop(end > 0 ? i + end + 1 : i + 1);
    } else if (ruby && !line.trim() && all[i + 1]?.trim() && /^\s*\^+\s*$/.test(all[i + 2] ?? "")) {
      drop(i + 3);
      ruby = false;
    } else if (/^goroutine \d+ \[/.test(line)) {
      const end = all.indexOf("", i);
      drop(end < 0 ? all.length : end);
    } else if (FRAME.test(line) || DETAIL.test(line)) said.trace.push(line);
    else if (line.trim()) said.lines.push(line.trimEnd());
  }
  return said;
}

/** Paths and links. A setting in one of them is not named by the app. */
const PATHS = /(?<![\w/.])(?:file:\/\/|https?:\/\/|[A-Za-z]:[\\/]|~\/|\.{0,2}\/)[^\s'"`()<>,;]+|(?<![\w/\\.-])[\w.@-]+(?:[\\/][\w.@-]+)+\.[a-z]\w*/g;

export type Named = "exact" | "other" | undefined;

/** Whether a line names a setting: as it is, or in another spelling such as `dbPort` or `db.port`. The name of the app, `prefix`, can be left out. */
export function names(line: string, name: string, prefix?: string): { how: Named; text: string } {
  const text = line.replace(PATHS, " ");
  const words = name.split("_").filter(Boolean);
  // PORT in small letters is a normal word. DB_PORT is not.
  const exact = whole(name, words.length > 1 ? "i" : "").exec(text);
  if (exact) return { how: "exact", text: exact[0] };
  for (const some of [words, shortName(name, prefix).split("_").filter(Boolean)]) {
    // One word alone says too little, except as an option: `--secret`.
    const spelling = some.length > 1 ? `(?<![A-Za-z0-9])${some.join("[ .-]?")}(?![A-Za-z0-9])` : `(?<![\\w-])--${some[0]}(?![\\w-])`;
    const other = new RegExp(spelling, "i").exec(text);
    if (other) return { how: "other", text: other[0] };
  }
  return { how: undefined, text: "" };
}

const FILLERS = new Set(["undefined", "null", "none", "nil", "nan", "true", "false"]);

/** The words of a line, without values, numbers and times. */
function wordsOf(line: string, values: string[]): string[] {
  let text = line;
  for (const value of values) text = text.replace(whole(value, "g"), " ");
  return (text.match(/\w+/g) ?? []).filter((word) => /^[A-Za-z_]{2,}$/.test(word)).map((word) => word.toLowerCase()).filter((word) => !FILLERS.has(word));
}

const STRONG = /^message: |^\W*(uncaught\s+)?(error|fatal|panic|critical|[\w.$:]*(error|exception|panic))\b/i;
/** `Timeout: 30s` is a setting, and not an error. */
const WEAK = /error|exception|fail|invalid|missing|required|must |cannot|can't|could not|couldn't|unable|refused|denied|panic|fatal|not (found|set|defined|valid|configured)|unknown|unexpected|timed? ?out(?!\w*["']?\s*[:=]\s*["']?\d)/i;
/** Said by the program that starts the app. */
const RUNNER = /^(npm|pnpm|yarn|bun)( error| ERR!|\b.*exit code)|^\s*ELIFECYCLE|^error Command failed|^info Visit |^> /i;

const MOST_LINES = 3;
const MOST_LETTERS = 300;

export class Judge {
  private readonly healthyLines: string[];
  private readonly runs: { run: Run; said: Said; fresh: string[] }[];

  /** `healthy` is the output of the normal starts, and `prefix` is what most names begin with. */
  constructor(healthy: string[], runs: Run[], private readonly prefix?: string) {
    this.healthyLines = healthy.flatMap((output) => read(output).lines);
    this.runs = runs.map((run) => {
      const said = read(run.start.output);
      return { run, said, fresh: this.fresh(said.lines, run) };
    });
  }

  /** Lines that the app does not print when it starts normally, apart from values. */
  private fresh(lines: string[], { setting, broken }: Run): string[] {
    const values = [...parts(setting.value), ...(broken ? parts(broken) : [])];
    const healthy = this.healthyLines.map((line) => ({ words: wordsOf(line, values), named: names(line, setting.name, this.prefix).how }));
    const known = new Set(healthy.map(({ words }) => words.join(" ")));
    const withName = healthy.filter(({ named }) => named).map(({ words }) => new Set(words));
    return lines.filter((line) => {
      if (RUNNER.test(line)) return false;
      const words = wordsOf(line, values);
      if (known.has(words.join(" "))) return false;
      // An app that prints all its settings names this one too, with the broken value or without a part of the list. A line with little more than the name is something else.
      return !(names(line, setting.name, this.prefix).how && withName.some((echo) => words.length * 2 >= echo.size && words.every((word) => echo.has(word))));
    });
  }

  all(): Judgement[] {
    const lineKey = (line: string): string => line.replace(/\d+/g, "0");
    /** Settings that were broken when a line appeared. */
    const seen = new Map<string, Set<string>>();
    for (const { run, fresh } of this.runs) {
      for (const line of fresh) {
        const key = lineKey(line);
        if (!seen.has(key)) seen.set(key, new Set());
        seen.get(key)!.add(run.setting.name);
      }
    }
    return this.runs.map(({ run, said, fresh }) => {
      const { setting, mistake, broken, start } = run;
      const { name } = setting;
      const found = fresh.map((line) => ({ line, ...names(line, name, this.prefix) }));
      const others = (line: string): string | undefined => [...seen.get(lineKey(line))!].find((other) => other !== name);
      const after = start.outcome === "started" ? "The app starts, but says so" : start.outcome === "stuck" ? "The app keeps trying, but says so" : "";

      const exact = found.filter(({ how }) => how === "exact");
      const own = exact.find(({ line }) => !others(line));
      if (own) return { verdict: "clear", message: message(fresh, own.line, true), reason: after };
      if (exact[0]) return { verdict: "partly", message: message(fresh, exact[0].line), reason: `Names ${name}, but says the same when ${others(exact[0].line)} is wrong` };
      const other = found.find(({ how }) => how === "other");
      if (other) return { verdict: "partly", message: message(fresh, other.line), reason: `Says "${other.text}", but not ${name}` };
      for (const clue of mistake.clues(setting, broken)) {
        const line = fresh.find((one) => whole(clue).test(one));
        if (line) return { verdict: "partly", message: message(fresh, line), reason: `Shows the broken value, but never mentions ${name}` };
      }

      const never = said.trace.some((line) => names(line, name).how === "exact") ? `Only the stack trace mentions ${name}` : `Never mentions ${name}`;
      if (start.outcome === "stuck") {
        const status = start.status === undefined ? "" : `. The address answers with status ${start.status}`;
        return { verdict: "stuck", message: message(fresh), reason: `Neither starts nor fails within ${Math.round(start.seconds)} seconds${status}. ${never}` };
      }
      if (start.outcome === "failed") return { verdict: "vague", message: message(fresh), reason: fresh.length ? never : `Stops without a message${start.code == null ? "" : `, with exit code ${start.code}`}` };
      const complaint = fresh.find((line) => STRONG.test(line) || WEAK.test(line));
      if (complaint) return { verdict: "vague", message: message(fresh, complaint), reason: `The app starts, and prints an error. ${never}` };
      return { verdict: "silent", message: null, reason: "The app starts as if nothing happened" };
    });
  }
}

/** The lines that say what is wrong. With `proof`, that line is one of them. A `brief` one only has that line and the next. */
function message(fresh: string[], proof?: string, brief = false): string | null {
  if (!fresh.length) return null;
  const strong = fresh.filter((line) => STRONG.test(line));
  const main = strong[0] ?? fresh.find((line) => WEAK.test(line)) ?? fresh.at(-1)!;
  const from = fresh.indexOf(proof ?? main);
  // What is indented below the message belongs to it.
  let end = from + 1;
  while (end < fresh.length && end - from < (brief ? 2 : MOST_LINES) && /^\s/.test(fresh[end]!)) end++;
  const shown = fresh.slice(from, end);
  if (proof && !brief && !STRONG.test(proof) && strong[0] && fresh.indexOf(strong[0]) < from) shown.unshift(strong[0]);
  const text = shown.map((line) => line.trim()).join("\n");
  return text.length > MOST_LETTERS ? `${text.slice(0, MOST_LETTERS)}...` : text;
}
