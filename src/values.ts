/** An address with a scheme, also `jdbc:postgresql://`: scheme, sign-in, host and port, the rest. */
const ADDRESS = /^([a-z][a-z0-9+.:-]*:\/\/)(?:([^/?#]*)@)?([^/?#@]*)(.*)$/is;
const LOCAL = /^(localhost|127(\.\d+){3}|0\.0\.0\.0|\[?::1?\]?)$/i;

export interface Address {
  scheme: string;
  signIn: string | undefined;
  /** Host and port. Empty for a file. */
  host: string;
  rest: string;
}

export function address(value: string): Address | undefined {
  const [, scheme, signIn, host, rest] = ADDRESS.exec(value) ?? [];
  return scheme === undefined ? undefined : { scheme, signIn, host: host!, rest: rest! };
}

export const isNumber = (value: string): boolean => /^-?\d+(\.\d+)?$/.test(value);

const decoded = (text: string): string => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

/** A value, and the parts of an address that a message can show without the rest. */
export function parts(value: string): string[] {
  const all = [value, ...value.split(/\r?\n/).filter((line) => line.length >= 8)];
  const url = address(value);
  if (url) {
    const hosts = url.host.split(",");
    const words = url.rest.split(/[/?#&=]/).filter((part) => part.length >= 6);
    const [user = "", ...password] = (url.signIn ?? "").split(":");
    all.push(url.signIn ?? "", user, password.join(":"), url.host, ...hosts, ...hosts.map((host) => host.replace(/:\d+$/, "")), url.rest, ...words);
  } else if (/^[\w.-]+:\d+$/.test(value)) all.push(value.replace(/:\d+$/, ""));
  return [...new Set(all.flatMap((part) => [part, decoded(part)]))].filter((part) => part.length > 1).sort((a, b) => b.length - a.length);
}

const SECRET = /KEY|SECRET|TOKEN|PASS|PWD|CREDENTIAL|AUTH|DSN|SALT|PRIVATE|SIGNATURE|\bPIN\b|_PIN\b/i;
/** Values that say nothing about anybody. Hiding them would make messages hard to read. */
const HARMLESS = /^(-?\d{1,5}(\.\d+)?|true|false|yes|no|on|off|none|null|development|production|staging|test|debug|info|warn|warning|error|https?|localhost(:\d+)?|127\.0\.0\.1(:\d+)?|0\.0\.0\.0(:\d+)?|\/)$/i;

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Find a text, but not as a part of a longer word. */
export const whole = (text: string, flags = ""): RegExp => new RegExp(`${/^\w/.test(text) ? "(?<!\\w)" : ""}${escape(text)}${/\w$/.test(text) ? "(?!\\w)" : ""}`, flags);

/** Replaces real values by `***`. */
export function masker(settings: Iterable<[name: string, value: string]>, system: Iterable<[name: string, value: string]>): (text: string) => string {
  const secrets = new Set<string>();
  for (const [name, value] of settings) for (const part of parts(value)) if (SECRET.test(name) || !(HARMLESS.test(part) || LOCAL.test(part))) secrets.add(part);
  // The rest of the environment can hold secrets too, such as the token of a CI job.
  for (const [name, value] of system) if (SECRET.test(name) && value.length >= 8) secrets.add(value);
  const forms = [...secrets].flatMap((secret) => [secret, JSON.stringify(secret).slice(1, -1), encodeURIComponent(secret)]);
  const patterns = [...new Set(forms)]
    .sort((a, b) => b.length - a.length)
    // A short one can be part of a normal word.
    .map((form) => (form.length < 8 ? whole(form).source : escape(form)));
  if (!patterns.length) return (text) => text;
  const pattern = new RegExp(patterns.join("|"), "g");
  const long = [...secrets].filter((secret) => secret.length >= 8);
  return (text) =>
    text.replace(pattern, "***").replace(SHORTENED, (all, start: string, dots: string, end: string) => {
      const [first, last] = [start.length > 2 && long.some((secret) => secret.startsWith(start)), end.length > 2 && long.some((secret) => secret.endsWith(end))];
      return first || last ? `${first ? "***" : start}${dots}${last ? "***" : end}` : all;
    });
}

/** Some libraries show only the start and the end of a value, such as `sk-12...89`. */
const SHORTENED = /([^\s'"`=,(]*)(\.{3}|…|\*{3,})([^\s'"`,)]*)/g;
