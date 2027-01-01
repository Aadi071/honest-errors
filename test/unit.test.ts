import { expect, test } from "vitest";
import { parseConfig } from "../dist/config.js";
import { Judge, names, read, type Run } from "../dist/judge.js";
import { MISTAKES, nowhere } from "../dist/mistakes.js";
import { markdown, text } from "../dist/report.js";
import { isWanted, Names } from "../dist/settings.js";
import type { Start } from "../dist/start.js";
import type { Report, Setting } from "../dist/types.js";
import { masker, parts, prefixOf } from "../dist/values.js";

const mistake = (name: string) => MISTAKES.find((one) => one.name === name)!;
const start = (output: string, outcome: Start["outcome"] = "failed"): Start => ({ outcome, output, seconds: 1, code: 1 });
const runOf = (output: string, { name = "DB_PORT", value = "5432", kind = "missing", outcome = "failed" as Start["outcome"] } = {}): Run => {
  const setting: Setting = { name, value };
  return { setting, mistake: mistake(kind), broken: mistake(kind).break({ [name]: value }, setting, "")[name], start: start(output, outcome) };
};
const judge = (output: string, options: Parameters<typeof runOf>[1] = {}, healthy = "") => new Judge([healthy], [runOf(output, options)]).all()[0]!;

test("a name in another spelling is found, but only as a whole word outside paths", () => {
  const how = (line: string, name = "DB_PORT") => names(line, name).how;
  expect(how("DB_PORT is required")).toBe("exact");
  expect(how("process.env.DB_PORT is not set")).toBe("exact");
  expect(how("  db_port\n    Field required")).toBe("exact");
  expect(how("Set DB_HOST/DB_PORT first")).toBe("exact");
  expect(how("Invalid value for dbPort")).toBe("other");
  expect(how("db.port must be a number")).toBe("other");
  expect(how("missing --db-port")).toBe("other");
  for (const line of ["MY_DB_PORT is required", "DB_PORTS", "/run/secrets/DB_PORT not found", "see https://docs.example.com/#DB_PORT", "at config/DB_PORT.ts", "C:\\app\\DB_PORT\\x", "Port should be >= 0"]) expect(how(line), line).toBeUndefined();
  expect(how("Port should be >= 0", "PORT")).toBeUndefined();
  expect(how("PORT is required", "PORT")).toBe("exact");
});

test("a name counts as another spelling without the name of the app, and as an option", () => {
  const how = (line: string, name: string, prefix?: string) => names(line, name, prefix).how;
  expect(how("Must provide a JWT secret", "PDS_JWT_SECRET", "PDS")).toBe("other");
  expect(how("Must provide a JWT secret", "PDS_JWT_SECRET")).toBeUndefined();
  expect(how("Must provide an admin password", "PDS_ADMIN_PASSWORD", "PDS")).toBe("other");
  expect(how("the port is in use", "PDS_PORT", "PDS")).toBeUndefined();
  expect(how("the required flag `--secret' was not specified", "SECRET")).toBe("other");
  for (const line of ["the secret is too short", "--secret-file is missing", "a--secret"]) expect(how(line, "SECRET"), line).toBeUndefined();
});

test("the name of the app is what most names begin with", () => {
  const names = (prefix: string): string[] => ["A", "B", "C", "D"].map((end) => `${prefix}_${end}`);
  expect(prefixOf([...names("SHOP"), "LOG_LEVEL"])).toBe("SHOP");
  expect(prefixOf(names("SHOP").slice(1))).toBeUndefined();
  expect(prefixOf([...names("SHOP"), "E_E", "F_F", "G_G", "H_H"])).toBeUndefined();
  expect(prefixOf([...names("DB"), "PORT"])).toBeUndefined();
});

test("stack traces and shown code are not what the app says", () => {
  const node = 'file:///C:/app/server.js:5\n  connect(process.env.DB_PORT);\n  ^\n\nRangeError [ERR_X]: Port should be >= 0\n    at connect (node:net:1:2)\n    at DB_PORT (C:\\app\\x.js:1:2) {\n  code: \'ERR_X\'\n}\n\nNode.js v22.14.0';
  expect(read(node).lines).toEqual(["RangeError [ERR_X]: Port should be >= 0"]);
  const python = 'Traceback (most recent call last):\n  File "/app/main.py", line 3, in <module>\n    port = int(os.getenv("DB_PORT"))\n               ~~~~~~^^^^\nTypeError: int() argument must be a string, not \'NoneType\'';
  expect(read(python).lines).toEqual(["TypeError: int() argument must be a string, not 'NoneType'"]);
  expect(judge(python)).toMatchObject({ verdict: "vague", reason: "Only the stack trace mentions DB_PORT" });
  const go = 'panic: strconv.Atoi: parsing "": invalid syntax\n\ngoroutine 1 [running]:\nmain.must(...)\n\t/app/main.go:9\nexit status 2';
  expect(read(go).lines).toEqual(['panic: strconv.Atoi: parsing "": invalid syntax']);
  const ruby = "app.rb:1:in 'Hash#fetch': key not found: \"DB_PORT\" (KeyError)\n\tfrom app.rb:1:in '<main>'";
  expect(judge(ruby).verdict).toBe("clear");
  const php = 'PHP Fatal error:  Uncaught Exception: no port in /app/DB_PORT.php:3\nStack trace:\n#0 /app/x.php(9): port("DB_PORT")\n#1 {main}';
  expect(judge(php).verdict).toBe("vague");
  const logged = JSON.stringify({ level: 50, err: { message: "connect failed", stack: "Error: connect failed\n    at DB_PORT (/app/x.js:1:2)" } });
  expect(judge(logged)).toMatchObject({ verdict: "vague", message: "message: connect failed" });
});

test("code that Ruby shows below an error is not what the app says", () => {
  // Real output of Ruby 3.3.8 and 4.1.0.
  const old = "nilcall.rb:2:in `connect': undefined method `to_str' for nil (NoMethodError)\n\n  port = ENV[\"DB_PORT\"].to_str + 1\n                       ^^^^^^^\n\tfrom nilcall.rb:4:in `<main>'";
  expect(read(old).lines).toEqual(["nilcall.rb:2:in `connect': undefined method `to_str' for nil (NoMethodError)"]);
  const now = "integer.rb:1:in 'Kernel#Integer': can't convert nil into Integer (TypeError)\n\nport = Integer(ENV[\"DB_PORT\"])\n               ^^^^^^^^^^^^^^\n\tfrom integer.rb:1:in '<main>'";
  for (const one of [old, now]) expect(judge(one)).toMatchObject({ verdict: "vague", reason: "Only the stack trace mentions DB_PORT" });
  // The message can have more lines, and each cause has its own code.
  const both = (line: string): string => `multi.rb:4:in '<main>': bad setup (ArgumentError)\n${line}\n\n  raise ArgumentError, "bad setup\\nDB_PORT is not a number"\n        ^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^\nmulti.rb:2:in 'Kernel#Integer': can't convert nil into Integer (TypeError)\n\n  Integer(ENV["DB_PORT"])\n          ^^^^^^^^^^^^^^\n\tfrom multi.rb:2:in '<main>'`;
  expect(judge(both("Not a number")).verdict).toBe("vague");
  expect(judge(both("DB_PORT is not a number")).verdict).toBe("clear");
  // Other tools mark a place in the same way, and what they show counts.
  for (const title of ["Error: cannot read the settings", "app.rb:9:in 'load': cannot read the settings (Settings::ParseError)"]) expect(judge(`${title}\n\nDB_PORT=abc\n        ^^^`).verdict).toBe("clear");
});

test("code in a Python exception group is not what the app says, and its messages are", () => {
  const group = (message: string): string => `  + Exception Group Traceback (most recent call last):
  |   File "/app/main.py", line 7, in <module>
  |     asyncio.run(main())
  |     ~~~~~~~~~~~^^^^^^^^
  | ExceptionGroup: unhandled errors in a TaskGroup (2 sub-exceptions)
  +-+---------------- 1 ----------------
    | Traceback (most recent call last):
    |   File "/app/main.py", line 3, in go
    |     port = int(os.environ.get("DB_PORT"))
    | TypeError: int() argument must be a string, not 'NoneType'
    +---------------- 2 ----------------
    | ExceptionGroup: inner (1 sub-exception)
    +-+---------------- 1 ----------------
      | Traceback (most recent call last):
      |   File "/app/main.py", line 4, in b
      |     raise ValueError(os.environ.get("DB_PORT"))
      | ${message}
      +------------------------------------
| DB_HOST | cache |`;
  expect(read(group("ValueError: no port")).lines).toEqual([
    "ExceptionGroup: unhandled errors in a TaskGroup (2 sub-exceptions)", "TypeError: int() argument must be a string, not 'NoneType'", "ExceptionGroup: inner (1 sub-exception)", "ValueError: no port", "| DB_HOST | cache |",
  ]);
  expect(judge(group("ValueError: no port"))).toMatchObject({ verdict: "vague", message: "TypeError: int() argument must be a string, not 'NoneType'", reason: "Only the stack trace mentions DB_PORT" });
  expect(judge(group("ValueError: DB_PORT is not set\n      |   give it a number"))).toMatchObject({ verdict: "clear", message: expect.stringContaining("ValueError: DB_PORT is not set\ngive it a number") });
});

test("code in a box from Rich is not what the app says, and another box is", () => {
  const box = `┌────────────── Traceback (most recent call last) ───────────────┐
│ /app/main.py:4 in <module>                                     │
│                                                                │
│ > 4 port = int(os.environ.get("DB_PORT"))                      │
│                                                                │
│ ┌──── locals ────┐                                             │
│ │ name = DB_PORT │                                             │
│ └────────────────┘                                             │
└────────────────────────────────────────────────────────────────┘
TypeError: int() argument must be a string`;
  const round = box.replace(/[┌┐└┘]/g, (corner) => ({ "┌": "╭", "┐": "╮", "└": "╰", "┘": "╯" })[corner]!).replace("> 4", "❱ 4");
  const ascii = box.replace(/[┌┐└┘]/g, "+").replaceAll("─", "-").replaceAll("│", "|");
  for (const one of [box, round, ascii]) {
    expect(read(one).lines).toEqual(["TypeError: int() argument must be a string"]);
    expect(judge(one)).toMatchObject({ verdict: "vague", reason: "Only the stack trace mentions DB_PORT" });
  }
  // In an exception group, the message is in the outer box.
  const inner = (message: string): string => ["┌─ Sub-exception #1 ─┐", ...box.split("\n").slice(0, -1).map((line) => `│ ${line} │`), `│ ${message} │`, "└──┘"].join("\n");
  expect(judge(inner("TypeError: no number")).verdict).toBe("vague");
  expect(judge(inner("ValueError: DB_PORT is not set")).verdict).toBe("clear");
  expect(judge("╭─ Error ─────────────╮\n│ DB_PORT is required │\n╰─────────────────────╯").verdict).toBe("clear");
});

test("what the app also says when it is healthy does not count", () => {
  const healthy = "[10:00:01] Settings: DB_PORT=5432 HOST=db\nConnecting to db:5432";
  expect(judge("[10:07:44] Settings: DB_PORT=undefined HOST=db\nConnecting to db:NaN\nError: no", {}, healthy)).toMatchObject({ verdict: "vague", message: "Error: no" });
  // With only one more word, it says something new.
  expect(judge("[10:07:44] Settings: DB_PORT=missing HOST=db", {}, healthy).verdict).toBe("clear");
  expect(judge("Connecting to db:1\nbye", { kind: "nothing listening" }, healthy)).toMatchObject({ verdict: "vague", message: "bye" });
  expect(judge("DB_PORT: required", {}, "DB_PORT: 5432").verdict).toBe("clear");
});

test("a line with only the name is new, also when a healthy app mentions the setting", () => {
  const healthy = 'UserWarning: The value of DATABASE_URL password is "changethis", for security, please change it';
  const options = { name: "DATABASE_URL", value: "postgres://db.example/shop" };
  expect(judge("1 validation error for Settings\nDATABASE_URL\n  Field required [type=missing]", options, healthy)).toMatchObject({ verdict: "clear", message: "DATABASE_URL\nField required [type=missing]" });
  expect(judge("settings: db_host=a db_port= smtp_host=b", { outcome: "started", kind: "empty" }, "settings: db_host=a db_port=5432 smtp_host=b").verdict).toBe("silent");
});

test("each verdict, with its reason", () => {
  expect(judge("Error: DB_PORT is not set")).toEqual({ verdict: "clear", message: "Error: DB_PORT is not set", reason: "" });
  expect(judge("Error: dbPort is not set")).toMatchObject({ verdict: "partly", reason: 'Says "dbPort", but not DB_PORT' });
  expect(judge("connect ECONNREFUSED 127.0.0.1:1", { kind: "nothing listening" })).toMatchObject({ verdict: "partly", reason: "Shows the broken value, but never mentions DB_PORT" });
  expect(judge("connect ECONNREFUSED 127.0.0.1:15", { kind: "nothing listening" }).verdict).toBe("vague");
  expect(judge("invalid literal for int(): 'not-a-number'", { kind: "wrong type" }).verdict).toBe("partly");
  expect(judge("")).toEqual({ verdict: "vague", message: null, reason: "Stops without a message, with exit code 1" });
  expect(judge("", { outcome: "started" })).toEqual({ verdict: "silent", message: null, reason: "The app starts as if nothing happened" });
  expect(judge("warning: DB_PORT is not set, using 5432", { outcome: "started" })).toMatchObject({ verdict: "clear", reason: "The app starts, but says so" });
  expect(judge("Error: cannot connect", { outcome: "started" })).toMatchObject({ verdict: "vague", reason: "The app starts, and prints an error. Never mentions DB_PORT" });
  expect(judge("", { outcome: "stuck" })).toMatchObject({ verdict: "stuck", reason: "Neither starts nor fails within 1 seconds. Never mentions DB_PORT" });
  expect(judge("waiting for DB_PORT", { outcome: "stuck" })).toMatchObject({ verdict: "clear", reason: "The app keeps trying, but says so" });
});

test("a setting with the word timeout in a normal log line is not an error", () => {
  const bolt = "2026/12/27 12:42:03.550 [INFO]  bolt store for sites [{FileName:./var/remark.db}], options {Timeout:30s NoGrowSync:false}";
  expect(judge(bolt, { outcome: "started" }).verdict).toBe("silent");
  expect(judge('{"msg":"pool ready","timeout": 5000}', { outcome: "started" }).verdict).toBe("silent");
  for (const line of ["connection timed out", "timeout of 5000ms exceeded", "Error: timeout: 5s"]) expect(judge(line, { outcome: "started" }).verdict, line).toBe("vague");
});

test("the message keeps the lines that belong together, without the noise of npm", () => {
  const output = "> shop@1.0.0 start\n> node app.js\n\n1 validation error for Settings\ndb_port\n  Field required [type=missing]\nnpm error Lifecycle script `start` failed with error:\nnpm error code 1";
  expect(judge(output)).toMatchObject({ verdict: "clear", message: "db_port\nField required [type=missing]" });
  expect(judge(`Error: ${"x".repeat(500)}`).message).toHaveLength(303);
});

test("errors of common libraries, as they really look", () => {
  const pydantic = 'Traceback (most recent call last):\n  File "C:\\app\\main.py", line 14, in <module>\n    settings = Settings()\npydantic_core._pydantic_core.ValidationError: 1 validation error for Settings\ndatabase_port\n  Field required [type=missing, input_value={}, input_type=dict]\n    For further information visit https://errors.pydantic.dev/2.10/v/missing';
  expect(judge(pydantic, { name: "DATABASE_PORT" })).toMatchObject({ verdict: "clear", message: "database_port\nField required [type=missing, input_value={}, input_type=dict]" });
  const uvicorn = 'ERROR:    Traceback (most recent call last):\n  File "main.py", line 18, in lifespan\n    redis.Redis.from_url(settings.redis_url).ping()\nredis.exceptions.ConnectionError: Error 111 connecting to localhost:6379. Connection refused.\n\nERROR:    Application startup failed. Exiting.';
  expect(judge(uvicorn, { name: "REDIS_URL", value: "redis://cache:1234" })).toEqual({ verdict: "vague", message: "redis.exceptions.ConnectionError: Error 111 connecting to localhost:6379. Connection refused.", reason: "Only the stack trace mentions REDIS_URL" });
  const zod = 'ZodError: [\n  {\n    "expected": "string",\n    "code": "invalid_type",\n    "path": [\n      "API_URL"\n    ],\n    "message": "Invalid input: expected string, received undefined"\n  }\n]\n    at app.mjs:2:120';
  expect(judge(zod, { name: "API_URL" })).toMatchObject({ verdict: "clear", message: '"API_URL"\n"message": "Invalid input: expected string, received undefined"' });
  const pino = JSON.stringify({ level: 50, time: 1, pid: 2, hostname: "pc", err: { type: "RangeError", message: "Port should be >= 0 and < 65536. Received type number (NaN).", stack: "RangeError: Port should be >= 0\n    at a (b.js:1:2)", code: "ERR_SOCKET_BAD_PORT" }, msg: "worker could not start" });
  expect(judge(pino)).toMatchObject({ verdict: "vague", message: "message: Port should be >= 0 and < 65536. Received type number (NaN)." });
});

test("settings are found in many languages", () => {
  const found = (file: string, code: string): string[] => {
    const all = new Names();
    all.read(file, code);
    return [...all.all().keys()];
  };
  expect(found("a.ts", 'process.env.A_A; process.env["B_B"]; process.env?.C_C; import.meta.env.VITE_X; import.meta.env.MODE; process.env.PATH; process.env.NODE_ENV; process.env.lower')).toEqual(["A_A", "B_B", "C_C", "VITE_X"]);
  expect(found("a.mjs", 'const { A_A, B_B: b, C_C = "1",\n D_D: d = 2, ...rest } = process.env;\nconst { x } = process.env.Z_Z;')).toEqual(["Z_Z", "A_A", "B_B", "C_C", "D_D"]);
  expect(found("a.ts", 'config.get<string>("A_A"); this.configService.getOrThrow("B_B"); env("C_C"); Deno.env.get("D_D"); myenv("E_E")')).toEqual(["A_A", "B_B", "C_C", "D_D"]);
  expect(found("a.py", 'os.environ["A_A"]; os.environ.get("B_B", 1); os.getenv(\'C_C\'); environ["D_D"]; env.str("E_E"); config("F_F")')).toEqual(["A_A", "B_B", "C_C", "D_D", "E_E", "F_F"]);
  expect(found("a.go", 'os.Getenv("A_A"); os.LookupEnv("B_B")\nPort int `env:"C_C,required"`')).toEqual(["A_A", "B_B", "C_C"]);
  expect(found("a.rb", 'ENV["A_A"]; ENV.fetch("B_B")')).toEqual(["A_A", "B_B"]);
  expect(found("a.php", 'getenv("A_A"); $_ENV["B_B"]; env("C_C", 1)')).toEqual(["A_A", "B_B", "C_C"]);
  expect(found("A.java", 'System.getenv("A_A"); @Value("${B_B:x}")')).toEqual(["A_A", "B_B"]);
  expect(found("src/application.yml", "url: ${A_A}\nx: ${B_B:1}")).toEqual(["A_A", "B_B"]);
  expect(found("a.rs", 'env::var("A_A"); dotenvy::var("B_B"); dotenvy::var_os("C_C")')).toEqual(["A_A", "B_B", "C_C"]);
  expect(found("a.cs", 'Environment.GetEnvironmentVariable("A_A"); builder.Configuration["B_B"]; _configuration["C_C"]')).toEqual(["A_A", "B_B", "C_C"]);
  expect(found("a.ex", 'System.fetch_env!("A_A")')).toEqual(["A_A"]);
  expect(found(".env.example", "# A comment\nA_A=1\nexport B_B = 2\n#C_C=3\nPATH=x\nlower=1")).toEqual(["A_A", "B_B", "lower"]);
});

test("the code is shown as the place of a setting before the example file", () => {
  const all = new Names();
  all.read("src/db.ts", "\n\nprocess.env.A_A");
  all.read(".env.example", "A_A=\nB_B=");
  expect([...all.all()]).toEqual([["A_A", { file: "src/db.ts", line: 3 }], ["B_B", { file: ".env.example", line: 2 }]]);
});

test("tests, packages and unknown files are not read", () => {
  for (const file of ["src/a.ts", ".env.example", ".example.env", "env.sample", ".env.tpl", ".env.example.local", "api/main.py", "src/main/resources/application-dev.yml"]) expect(isWanted(file), file).toBe(true);
  for (const file of ["src/a.test.ts", "node_modules/x/a.js", "tests/a.py", "test_a.py", "dist/a.js", "README.md", ".env", ".env.local", ".env.development.local", "types.d.ts"]) expect(isWanted(file), file).toBe(false);
});

test("an address where nothing listens is of the same kind", () => {
  const other = (value: string, name = "X"): string | undefined => nowhere({ name, value });
  expect(other("postgres://me:pw@db:5432/shop?ssl=1")).toBe("postgres://me:pw@127.0.0.1:1/shop?ssl=1");
  expect(other("mongodb://a:1,b:2/x")).toBe("mongodb://127.0.0.1:1/x");
  expect(other("mongodb+srv://me:p%40w@cluster.example.net/x")).toBe("mongodb+srv://me:p%40w@honest-errors.invalid/x");
  expect(other("jdbc:postgresql://db:5432/shop")).toBe("jdbc:postgresql://127.0.0.1:1/shop");
  expect(other("db:5432")).toBe("127.0.0.1:1");
  expect(other("a:9092,b:9092", "KAFKA_BROKERS")).toBe("127.0.0.1:1,127.0.0.1:1");
  expect(other(" me:pw@a:9092 , other:p%40ss@b:9093,cache-3.local:9094 ")).toBe(" me:pw@127.0.0.1:1 , other:p%40ss@127.0.0.1:1,127.0.0.1:1 ");
  for (const value of ["a:9092,b", "a:9092,,b:9092", "a:9092,b:9092/other"]) expect(other(value), value).toBeUndefined();
  for (const name of ["SERVER_HOST", "CORS_ORIGINS"]) expect(other("a:9092,b:9092", name), name).toBeUndefined();
  expect(nowhere({ name: "KAFKA_BROKERS", value: "a:9092, me:pw@127.0.0.1:3000" }, { url: "http://localhost:3000/health" })).toBeUndefined();
  expect(other("5432", "DB_PORT")).toBe("1");
  expect(other("db.internal", "DB_HOST")).toBe("honest-errors.invalid");
  for (const [value, name] of [["sqlite:///db.sqlite3", "X"], ["3000", "PORT"], ["0.0.0.0", "HOST"], ["3000", "SERVER_PORT"], ["12", "RETRIES"], ["a sentence", "X"]]) expect(other(value!, name), name).toBeUndefined();
});

test("an address of the app itself is not one where something has to listen", () => {
  const about = { url: "http://localhost:3000/health", prefix: "PDS" };
  const other = (value: string, name: string) => nowhere({ name, value }, about);
  for (const [value, name] of [
    ["http://localhost:3000", "CLIENT_URL"], ["http://127.0.0.1:3000/x", "X_URL"], ["localhost:3000", "DEFAULT_DOMAIN"], ["3000", "REMARK_PORT"],
    ["pds.example.com", "PDS_HOSTNAME"], ["2583", "PDS_PORT"], ["http://localhost:5173", "CORS_ORIGIN"], ["https://shop.example", "PUBLIC_URL"],
  ]) expect(other(value!, name!), name).toBeUndefined();
  expect(other("http://localhost:3001", "BILLING_URL")).toBe("http://127.0.0.1:1");
  expect(other("https://plc.directory", "PDS_DID_PLC_URL")).toBe("https://127.0.0.1:1");
  expect(other("cache.internal", "REDIS_HOST")).toBe("honest-errors.invalid");
  expect(other("5432", "PDS_DB_PORT")).toBe("1");
  // Some names of its own begin like most others.
  const app = { prefix: "APP" };
  for (const name of ["APP_URL", "APP_SITE_URL"]) expect(MISTAKES.at(-1)!.appliesTo({ name, value: "http://shop.test:8080" }, app), name).toBe(false);
  const api = { name: "APP_BILLING_URL", value: "http://shop.test:8080" };
  expect(MISTAKES.at(-1)!.appliesTo(api, app)).toBe(true);
  expect(MISTAKES.at(-1)!.break({}, api, "")).toEqual({ APP_BILLING_URL: "http://127.0.0.1:1" });
});

test("parts of a value are hidden too, and harmless values are not", () => {
  const mask = masker([["DATABASE_URL", "postgres://admin:p%40ss@db.example.com:5432/shop_main"], ["LOG_LEVEL", "debug"], ["PORT", "3000"], ["DB_PASSWORD", "test"], ["REGION", "eu"], ["KEY_FILE", 'line one of it\nline "two" of it']], [["GH_TOKEN", "ghs_12345678"], ["EDITOR", "some-editor"]]);
  expect(mask("admin p%40ss p@ss db.example.com:5432 db.example.com shop_main")).toBe("*** *** *** *** *** ***");
  expect(mask("debug on 3000 in development with some-editor")).toBe("debug on 3000 in development with some-editor");
  expect(mask("test latest eu neutral")).toBe("*** latest *** neutral");
  expect(mask('line one of it / line \\"two\\" of it / ghs_12345678')).toBe("*** / *** / ***");
  expect(parts("https://hooks.example.com/services/T0001/secretpart")).toContain("secretpart");
  const brokers = masker([["KAFKA_BROKERS", "me:pw@a:9092, other:s%40fe@broker.local:9093,localhost:9094"]], []);
  expect(brokers("me pw me:pw@a:9092 a:9092 other s%40fe s@fe broker.local:9093 broker.local")).toBe("*** *** *** *** *** *** *** *** ***");
  expect(brokers("localhost:9094 9092 debug")).toBe("localhost:9094 9092 debug");
  expect(masker([], [])("x")).toBe("x");
});

test("a shortened secret is hidden, and other dots stay", () => {
  const mask = masker([["REDIS_URL", "redis://cache.example.com:6379/0"], ["API_KEY", "sk-proj-1234567890"]], []);
  expect(mask("input_value={'redis_url': 'redis://ca...e', 'key': 'sk-pr...7890'} … sk-p***890")).toBe("input_value={'redis_url': '***...e', 'key': '***...***'} … *********");
  expect(mask("Loading... main.go:3 panic: main.must(...) a...b")).toBe("Loading... main.go:3 panic: main.must(...) a...b");
});

test("a config with a mistake is refused", () => {
  const good = { $schema: "x", start: "npm start", ready: { url: "http://localhost:3000", seconds: 20 }, envFile: ".env.test", optional: [{ name: "A", reason: "b" }], min: 80 };
  const { $schema: _, ...rest } = good;
  expect(parseConfig(`\uFEFF${JSON.stringify(good)}`)).toEqual(rest);
  for (const [config, problem] of [
    ["{", "not valid JSON"], ["[]", "must be an object"], ['{"strat":"x"}', 'unknown setting "strat"'], ['{"ready":{"uri":"x"}}', 'unknown setting "uri"'], ['{"ready":{"seconds":0}}', "above 0"],
    ['{"ready":{"url":"http://localhost:3000","line":"never printed"}}', 'use either "url" or "line" in "ready"'],
    ['{"optional":[{"name":"A"}]}', 'needs a "reason"'], ['{"optional":[{"name":"A","reason":"b","mistakes":[]}]}', "must be a list"], ['{"min":101}', "from 0 to 100"], ['{"start":1}', "must be a text"],
  ] as const) expect(() => parseConfig(config), config).toThrow(problem);
});

const report = (more: Partial<Report> = {}): Report => ({
  score: 0, min: 100, counts: { vague: 2, stuck: 0, silent: 0, partly: 0, clear: 0 }, unsure: [], optional: [], startsWithout: [], unset: [], starts: 4, notes: [],
  results: ["missing", "empty"].map((name) => ({ setting: "A_KEY", mistake: name, verdict: "vague", started: false, message: "bad `x` @someone <img>", reason: "Never mentions A_KEY", file: "a.ts", line: 3 })),
  ...more,
});

test("the same answer to several mistakes is shown once", () => {
  expect(text(report())).toBe("Score 0: 0 of 2 setup mistakes explain themselves\n\n  Vague   A_KEY missing, empty\n          | bad `x` @someone <img>\n          Never mentions A_KEY\n          a.ts:3");
});

test("text from the app cannot change a comment", () => {
  const body = markdown(report());
  expect(body).toContain("- `` bad `x` @someone <img> ``");
  expect(body).toContain("- Never mentions A\\_KEY");
  expect(text(report({ results: [{ ...report().results[0]!, message: "a\u001b[31m\u202eb" }] }))).toContain("a\\u{1b}[31m\\u{202e}b");
  expect(markdown(report(), 100)).toContain("too long for a comment");
});
