/** A mistake that the user can correct. Shown without a stack trace. */
export class SetupError extends Error {}

export type Env = Record<string, string>;

export interface Setting {
  name: string;
  /** Its value when the app starts normally. */
  value: string;
  /** Where the code uses it, or where the example file lists it. */
  file?: string;
  line?: number;
}

/** What is known about the app itself. */
export interface About {
  /** The address that answers when it has started. */
  url?: string;
  /** What most of its names begin with, such as `SHOP` in `SHOP_PORT`. */
  prefix?: string;
}

/** One way to break a setting. */
export interface Mistake {
  name: string;
  appliesTo(setting: Setting, about: About): boolean;
  /** The settings for this run, with only this one broken. `folder` is a temporary folder for files. */
  break(env: Env, setting: Setting, folder: string): Env;
  /** Words that show that a message is about this mistake, such as the broken value. */
  clues(setting: Setting, broken: string | undefined): string[];
}

/** From worst to best. */
export const VERDICTS = ["vague", "stuck", "silent", "partly", "clear"] as const;
export type Verdict = (typeof VERDICTS)[number];

export interface Result {
  setting: string;
  mistake: string;
  verdict: Verdict;
  /** The app started, in spite of the mistake. */
  started: boolean;
  /** What the app said about it. Real values are replaced by `***`. */
  message: string | null;
  reason: string;
  file?: string;
  line?: number;
}

export interface Report {
  /** 0 to 100. `null` when there was no message to judge. A result that is "partly" counts as half, and one that is "silent" does not count. */
  score: number | null;
  /** The lowest score that is accepted. */
  min: number;
  counts: Record<Verdict, number>;
  results: Result[];
  /** Mistakes whose result says nothing about the message. They do not count. */
  unsure: { setting: string; mistake: string; reason: string }[];
  /** Settings that may be wrong, from the config file. They do not count. */
  optional: { setting: string; mistakes: string[]; reason: string }[];
  /** Settings that the app starts without, and says nothing. Most of them have a default. They do not count when they are missing. */
  startsWithout: string[];
  /** Settings without a value in a normal start, so there was nothing to break. */
  unset: string[];
  /** How often the app was started. */
  starts: number;
  /** With `--base`: the commit that the settings were compared with. */
  base?: string;
  notes: string[];
}
