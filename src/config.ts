import { SetupError } from "./types.js";

export const CONFIG_FILE = "honest-errors.config.json";

export interface Optional {
  name: string;
  reason: string;
  /** Only these mistakes. Default: all of them. */
  mistakes?: string[];
}

export interface Config {
  start?: string;
  ready: { url?: string; line?: string; seconds?: number };
  envFile?: string;
  optional: Optional[];
  min?: number;
}

export function parseConfig(text: string | undefined): Config {
  const config: Config = { ready: {}, optional: [] };
  if (text === undefined) return config;
  let given: Record<string, unknown>;
  try {
    given = JSON.parse(text.replace(/^\uFEFF/, "")) as typeof given;
  } catch (error) {
    throw new SetupError(`${CONFIG_FILE} is not valid JSON: ${(error as Error).message}`);
  }
  const bad = (problem: string): never => {
    throw new SetupError(`${CONFIG_FILE}: ${problem}`);
  };
  const filled = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
  const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
  if (!isObject(given)) return bad("it must be an object");
  for (const [key, value] of Object.entries(given)) {
    if (key === "$schema") continue;
    if (key === "start" || key === "envFile") {
      if (!filled(value)) return bad(`"${key}" must be a text`);
      config[key] = value;
    } else if (key === "ready") {
      if (!isObject(value)) return bad('"ready" must be an object such as { "url": "http://localhost:3000/health" }');
      const { url, line, seconds, ...rest } = value;
      const [unknown] = Object.keys(rest);
      if (unknown !== undefined) return bad(`unknown setting "${unknown}" in "ready"`);
      if (url !== undefined && !filled(url)) return bad('"url" in "ready" must be a text');
      if (line !== undefined && !filled(line)) return bad('"line" in "ready" must be a text');
      if (url !== undefined && line !== undefined) return bad('use either "url" or "line" in "ready"');
      if (seconds !== undefined && !(typeof seconds === "number" && seconds > 0)) return bad('"seconds" in "ready" must be a number above 0');
      config.ready = value as Config["ready"];
    } else if (key === "optional") {
      if (!Array.isArray(value)) return bad('"optional" must be a list');
      for (const one of value as Partial<Optional>[]) {
        if (!filled(one?.name)) return bad('every item in "optional" needs a "name"');
        if (!filled(one.reason)) return bad(`"${one.name}" in "optional" needs a "reason"`);
        if (one.mistakes !== undefined && !(Array.isArray(one.mistakes) && one.mistakes.length > 0 && one.mistakes.every(filled))) return bad(`"mistakes" of "${one.name}" must be a list such as ["missing", "empty"]`);
      }
      config.optional = value as Optional[];
    } else if (key === "min") {
      if (!isPercentage(value)) return bad('"min" must be a number from 0 to 100');
      config.min = value;
    } else return bad(`unknown setting "${key}"`);
  }
  return config;
}

export const isPercentage = (value: unknown): value is number => typeof value === "number" && value >= 0 && value <= 100;
