import { address, isNumber } from "./values.js";
import type { Env, Mistake, Setting } from "./types.js";

/** Port 1 is reserved, and nothing uses it. */
const NOWHERE = "127.0.0.1:1";
/** Names that end in `.invalid` never exist (RFC 2606). */
const NO_HOST = "honest-errors.invalid";
/** Where the app itself listens. Nobody else has to listen there. */
const OWN = /^((APP|SERVER|HTTPS?|LISTEN|METRICS|WEB|API|BACKEND|FRONTEND)_)?(PORT|HOST|HOSTNAME)$|BIND|LISTEN/i;

const set = (env: Env, { name }: Setting, value: string): Env => ({ ...env, [name]: value });

/** Another address of the same kind, where nothing answers. */
export function nowhere({ name, value }: Setting): string | undefined {
  const url = address(value);
  if (url) {
    if (!url.host) return undefined;
    // `mongodb+srv` looks up a name, and refuses a port.
    return `${url.scheme}${url.signIn === undefined ? "" : `${url.signIn}@`}${/\+srv:/i.test(url.scheme) ? NO_HOST : NOWHERE}${url.rest}`;
  }
  if (OWN.test(name)) return undefined;
  if (/^[\w.-]+:\d+$/.test(value)) return NOWHERE;
  if (/PORT$/i.test(name) && isNumber(value)) return "1";
  if (/HOST(NAME)?$/i.test(name) && /^[\w.:-]+$/.test(value)) return NO_HOST;
  return undefined;
}

const missing: Mistake = {
  name: "missing",
  appliesTo: () => true,
  break(env, { name }) {
    const { [name]: _, ...rest } = env;
    return rest;
  },
  clues: () => [],
};

const empty: Mistake = {
  name: "empty",
  appliesTo: () => true,
  break: (env, setting) => set(env, setting, ""),
  clues: () => [],
};

const wrongType: Mistake = {
  name: "wrong type",
  appliesTo: ({ value }) => isNumber(value) || address(value) !== undefined,
  break: (env, setting) => set(env, setting, isNumber(setting.value) ? "not-a-number" : "not-a-url"),
  clues: (_, broken) => (broken ? [broken] : []),
};

const nothingListening: Mistake = {
  name: "nothing listening",
  appliesTo: (setting) => nowhere(setting) !== undefined,
  break: (env, setting) => set(env, setting, nowhere(setting)!),
  clues: (_, broken) => (broken === "1" ? [":1", "port 1", "port: 1", "port=1"] : [NOWHERE, NO_HOST]),
};

export const MISTAKES: readonly Mistake[] = [missing, empty, wrongType, nothingListening];
