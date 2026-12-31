/** An address with a scheme, also `jdbc:postgresql://`: scheme, sign-in, host and port, the rest. */
const ADDRESS = /^([a-z][a-z0-9+.:-]*:\/\/)(?:([^/?#]*)@)?([^/?#@]*)(.*)$/is;
export const LOCAL = /^(localhost|127(\.\d+){3}|0\.0\.0\.0|\[?::1?\]?)$/i;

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

/** A list of `host:port` pairs. Keep the sign-in and spaces around each address. */
export function addressList(value: string) {
  if (!value.includes(",")) return undefined;
  const list = [];
  for (const entry of value.split(",")) {
    const [, before, signIn, host, after] = /^(\s*(?:([^\s/?#]+)@)?)([\w.-]+:\d+)(\s*)$/.exec(entry) ?? [];
    if (!host) return undefined;
    list.push({ entry: entry.trim(), before: before!, signIn, host, after: after! });
  }
  return list;
}

/** Host and port of an address, or of `host:port`. */
export function place(value: string): { host: string; port: string } | undefined {
  const url = address(value);
  const [, host, port] = /^(\[.*\]|[\w.-]+)(?::(\d+))?$/.exec(url ? url.host : value) ?? [];
  if (!host || (!url && !port)) return undefined;
  return { host, port: port ?? (/^(https|wss):/i.test(url!.scheme) ? "443" : "80") };
}

/** Names of other programs. When most settings begin with `DB_`, that is not the name of the app. */
const OTHERS = /^(DB|DATABASE|SQL|PG|POSTGRES(QL)?|MYSQL|MARIADB|MONGO(DB)?|REDIS|CACHE|SMTP|MAIL(ER)?|EMAIL|IMAP|KAFKA|RABBITMQ|AMQP|QUEUE|ELASTIC(SEARCH)?|S3|MINIO|AWS|AZURE|GCP|GOOGLE|GITHUB|OPENAI|STRIPE|OIDC|OAUTH|LDAP|AUTH|API)$/i;

/** What most names begin with, when that is the name of the app: `SHOP` for `SHOP_PORT`, `SHOP_API_KEY` and so on. */
export function prefixOf(names: string[]): string | undefined {
  for (const [prefix, all] of Map.groupBy(names, (name) => name.split("_")[0]!)) {
    if (prefix && all.length >= 4 && all.length > names.length / 2 && !OTHERS.test(prefix)) return prefix;
  }
  return undefined;
}

/** A name without the name of the app. */
export const shortName = (name: string, prefix: string | undefined): string => (prefix && name.startsWith(`${prefix}_`) ? name.slice(prefix.length + 1) : name);

export const isNumber = (value: string): boolean => /^-?\d+(\.\d+)?$/.test(value);

const decoded = (text: string): string => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

function signInParts(signIn = ""): string[] {
  const [user = "", ...password] = signIn.split(":");
  return [signIn, user, password.join(":")];
}

/** A value, and the parts of an address that a message can show without the rest. */
export function parts(value: string): string[] {
  const all = [value, ...value.split(/\r?\n/).filter((line) => line.length >= 8)];
  const url = address(value);
  if (url) {
    const hosts = url.host.split(",");
    const words = url.rest.split(/[/?#&=]/).filter((part) => part.length >= 6);
    all.push(...signInParts(url.signIn), url.host, ...hosts, ...hosts.map((host) => host.replace(/:\d+$/, "")), url.rest, ...words);
  } else if (/^[\w.-]+:\d+$/.test(value)) all.push(value.replace(/:\d+$/, ""));
  else {
    for (const { entry, signIn, host } of addressList(value) ?? []) all.push(entry, ...signInParts(signIn), host, host.replace(/:\d+$/, ""));
  }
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
