import { address, addressList, isNumber, LOCAL, place, shortName } from "./values.js";
import type { About, Env, Mistake, Setting } from "./types.js";

/** Port 1 is reserved, and nothing uses it. */
const NOWHERE = "127.0.0.1:1";
/** Names that end in `.invalid` never exist (RFC 2606). */
const NO_HOST = "honest-errors.invalid";
/** Where the app itself listens. Nobody else has to listen there. */
const OWN = /^((APP|SERVER|HTTPS?|LISTEN|METRICS|WEB|API|BACKEND|FRONTEND)_)?(PORT|HOST|HOSTNAME)$|BIND|LISTEN/i;

/** Where people reach the app. It goes into links and headers, and the app does not connect to it. */
const PUBLIC = /(^|_)ORIGINS?$|^(APP|SITE|PUBLIC|EXTERNAL|CANONICAL|FRONTEND)_(URL|URI|ROOT)$|BIND|LISTEN/i;

/** Whether a setting has the address that answers when the app has started. */
function isHere({ name, value }: Setting, url: string | undefined): boolean {
  const here = url === undefined ? undefined : place(url);
  if (!here) return false;
  if (/PORT$/i.test(name) && value === here.port) return true;
  const there = place(value);
  return there?.port === here.port && (there.host === here.host || (LOCAL.test(there.host) && LOCAL.test(here.host)));
}

const set = (env: Env, { name }: Setting, value: string): Env => ({ ...env, [name]: value });

/** Another address of the same kind, where nothing answers. `undefined` for an address of the app itself. */
export function nowhere(setting: Setting, about: About = {}): string | undefined {
  const { value } = setting;
  // APP_URL stays an address of the app when APP is what most names begin with.
  const isNamed = (kind: RegExp): boolean => [setting.name, shortName(setting.name, about.prefix)].some((name) => kind.test(name));
  if (isHere(setting, about.url)) return undefined;
  const url = address(value);
  if (url) {
    if (!url.host || isNamed(PUBLIC)) return undefined;
    // `mongodb+srv` looks up a name, and refuses a port.
    return `${url.scheme}${url.signIn === undefined ? "" : `${url.signIn}@`}${/\+srv:/i.test(url.scheme) ? NO_HOST : NOWHERE}${url.rest}`;
  }
  if (isNamed(OWN)) return undefined;
  const list = addressList(value);
  if (list) {
    if (isNamed(PUBLIC) || list.some(({ host }) => isHere({ ...setting, value: host }, about.url))) return undefined;
    return list.map(({ before, after }) => `${before}${NOWHERE}${after}`).join(",");
  }
  if (/^[\w.-]+:\d+$/.test(value)) return NOWHERE;
  if (/PORT$/i.test(setting.name) && isNumber(value)) return "1";
  if (/HOST(NAME)?$/i.test(setting.name) && /^[\w.:-]+$/.test(value)) return NO_HOST;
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
  appliesTo: (setting, about) => nowhere(setting, about) !== undefined,
  break: (env, setting) => set(env, setting, nowhere(setting)!),
  clues: (_, broken) => (broken === "1" ? [":1", "port 1", "port: 1", "port=1"] : [NOWHERE, NO_HOST]),
};

export const MISTAKES: readonly Mistake[] = [missing, empty, wrongType, nothingListening];
