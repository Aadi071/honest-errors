import { CONFIG_FILE } from "./config.js";
import type { Report, Result, Verdict } from "./types.js";

export const FORMATS = ["text", "json", "github"] as const;
export type Format = (typeof FORMATS)[number];

const LABELS: Record<Verdict, string> = { vague: "Vague", stuck: "Stuck", silent: "Silent", partly: "Partly", clear: "Clear" };
const WIDTH = Math.max(...Object.values(LABELS).map((label) => label.length));

const count = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
/** Make characters visible that cannot be seen, or that change how the text around them is shown. */
const visible = (text: string): string => text.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, (char) => (char === "\t" ? " " : `\\u{${char.codePointAt(0)!.toString(16)}}`));

export const passed = ({ score, min }: Report): boolean => score === null || score >= min;

/** The same answer to several mistakes in one setting is shown once. */
interface Group extends Result {
  mistakes: string[];
}

function groups(results: Result[]): Group[] {
  const all = new Map<string, Group>();
  for (const one of results) {
    const key = JSON.stringify([one.setting, one.verdict, one.message, one.reason]);
    const group = all.get(key);
    if (group) group.mistakes.push(one.mistake);
    else all.set(key, { ...one, mistakes: [one.mistake] });
  }
  return [...all.values()];
}

/** One line that says how good it is. */
export function headline({ score, counts, results, startsWithout, base, min }: Report): string {
  if (score === null) return results.length || startsWithout.length ? "No message to judge: the app always starts and says nothing" : base ? "No new settings to check" : "Nothing could be judged";
  const of = `${counts.clear} of ${count(results.length - counts.silent, `${base ? "new " : ""}setup mistake`)} ${counts.clear === 1 ? "explains itself" : "explain themselves"}`;
  return `Score ${score}: ${of}${counts.partly ? `, ${counts.partly} partly` : ""}${counts.silent ? `. ${counts.silent} more ${counts.silent === 1 ? "is" : "are"} silent` : ""}${min < 100 ? `. At least ${min} is needed` : ""}`;
}

/** What was not checked, and why. */
function rest(report: Report): string[] {
  return [
    ...[...Map.groupBy(report.unsure, ({ mistake, reason }) => `${mistake}. ${reason}`)].map(([why, all]) => `Not judged: ${all.map(({ setting }) => setting).join(", ")} ${why}`),
    ...report.optional.map(({ setting, mistakes, reason }) => `Optional: ${setting}${mistakes.length ? ` ${mistakes.join(", ")}` : ""}. ${reason}`),
    ...(report.startsWithout.length ? [`Starts without: ${report.startsWithout.join(", ")}. ${report.startsWithout.length === 1 ? "It does" : "They do"} not count when missing. Check that ${report.startsWithout.length === 1 ? "it" : "each one"} has a good default`] : []),
    ...(report.unset.length ? [`Not checked, because ${report.unset.length === 1 ? "it has" : "they have"} no value in a normal start: ${report.unset.join(", ")}`] : []),
    ...(report.counts.silent ? [`Silent results do not count. Check that the app can really do without these settings. To leave one out, list it under "optional" in ${CONFIG_FILE}, with the reason`] : []),
    ...report.notes.map((note) => `Note: ${note}`),
  ].map(visible);
}

export function text(report: Report): string {
  const lines = [headline(report), ""];
  const indent = " ".repeat(WIDTH + 4);
  for (const { verdict, setting, mistakes, message, reason, file, line } of groups(report.results)) {
    lines.push(`  ${LABELS[verdict].padEnd(WIDTH)}  ${setting} ${mistakes.join(", ")}`);
    for (const one of message?.split("\n") ?? []) lines.push(`${indent}| ${visible(one)}`);
    if (reason) lines.push(`${indent}${visible(reason)}`);
    if (file && verdict !== "clear") lines.push(`${indent}${visible(file)}:${line}`);
    lines.push("");
  }
  const more = rest(report);
  if (more.length) lines.push(...more, "");
  return lines.join("\n").trimEnd();
}

/** Text from the app goes into code marks, so it cannot add links, mentions or markup to a comment. */
function code(value: string): string {
  const flat = visible(value) || " ";
  const longest = Math.max(0, ...[...flat.matchAll(/`+/g)].map((match) => match[0].length));
  const fence = "`".repeat(longest + 1);
  // Markdown takes one space away at each end, but only when both ends have one.
  const space = longest || /^ .* $/.test(flat) ? " " : "";
  return `${fence}${space}${flat}${space}${fence}`;
}

const fold = (summary: string, lines: string[]): string[] => ["<details>", `<summary>${summary}</summary>`, "", ...lines, "", "</details>", ""];
const item = ({ verdict, setting, mistakes, message, reason, file, line }: Group): string[] => [
  `**${LABELS[verdict]}**: ${code(setting)} ${mistakes.join(", ")}`,
  "",
  ...(message?.split("\n").map((one) => `- ${code(one)}`) ?? []),
  ...(reason ? [`- ${reason.replace(/[\\`*_<>[\]@#|~]/g, "\\$&")}`] : []),
  ...(file && verdict !== "clear" ? [`- ${code(`${file}:${line}`)}`] : []),
  "",
];

const SHOWN = 10;

/** A comment for the pull request. `limit` keeps it below the size that GitHub accepts. */
export function markdown(report: Report, limit = 60_000): string {
  const all = groups(report.results);
  const [open, clear] = [all.filter(({ verdict }) => verdict !== "clear"), all.filter(({ verdict }) => verdict === "clear")];
  const lines = ["### honest-errors", "", `${headline(report)}.`, "", ...open.slice(0, SHOWN).flatMap(item)];
  if (open.length > SHOWN) lines.push(...fold(`${open.length - SHOWN} more`, open.slice(SHOWN).flatMap(item)));
  if (clear.length) lines.push(...fold(`${report.counts.clear} clear`, clear.flatMap(item)));
  const more = rest(report);
  if (more.length) lines.push(...fold("Not checked", more.map((one) => `- ${code(one)}`)));
  const full = lines.join("\n").trimEnd();
  if (full.length <= limit) return full;
  // Cutting inside a fold would break the page, so give the short version.
  return [...lines.slice(0, 3), "", "The full list is too long for a comment. It is in the log of this job."].join("\n");
}
