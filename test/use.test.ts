// The promises of the tool, F6 and F8 to F10, with real apps. F7 is in processes.test.ts.
import { expect, test } from "vitest";
import { check, text, type Mistake } from "../dist/index.js";
// @ts-expect-error A plugin can be plain JavaScript, without types.
import plugin from "../examples/broken-json-plugin.mjs";
// @ts-expect-error A plugin can be plain JavaScript, without types.
import missingFilePlugin from "../examples/missing-file-plugin.mjs";
import { cli, commit, env, folder, freePort, git, needs, run, verdicts, write } from "./fixture.js";

test("F6: real values never appear, in any format", async () => {
  const secrets = { DATABASE_URL: "postgres://admin:hunter22@db.internal.example/shop", API_TOKEN: "tok_1234567890", SHORT_PASSWORD: "abc" };
  const code = 'const e = process.env;\nif (!e.DATABASE_URL || !e.API_TOKEN || !e.SHORT_PASSWORD) throw new Error(`cannot sign in as admin with hunter22 at db.internal.example, token ${e.API_TOKEN}, password abc, ci ${e.CI_SECRET}, all ${JSON.stringify(e.DATABASE_URL)}`);';
  const dir = folder({ "app.mjs": code, ".env.test": env(secrets) });
  const check = async (format: string): Promise<void> => {
    const { code, stdout } = await cli(["-e", ".env.test", "-f", format, "--", "node app.mjs"], dir, { CI_SECRET: "ci-secret-value", GITHUB_EVENT_PATH: "", GITHUB_STEP_SUMMARY: "" });
    expect(code).toBe(1);
    expect(stdout).toContain("cannot sign in as *** with *** at ***");
    for (const secret of ["admin", "hunter22", "db.internal", "tok_", "abc", "ci-secret"]) expect(stdout).not.toContain(secret);
  };
  await Promise.all(["text", "json", "github"].map(check));
});

test("F6: values of settings that are not checked stay hidden too", async () => {
  const code = 'if (!process.env.A_KEY) throw new Error(`no key for ${process.env.OTHER_URL} and ${process.env.PLACE}`);';
  const values = { A_KEY: "x", OTHER_URL: "https://me:hunter22@internal.example/path", PLACE: "berlin-office" };
  const { results } = await run(code, values, { settings: ["A_KEY"], only: ["missing"] });
  expect(results[0]!.message).toBe("Error: no key for *** and ***");
});

test("F8: optional settings do not change the score", async () => {
  const [code, values] = [`${needs("A_KEY")}if (process.env.SENTRY_DSN !== "https://key@sentry.example.com/1") process.exit(1);`, { A_KEY: "x", SENTRY_DSN: "https://key@sentry.example.com/1" }];
  expect((await run(code, values)).score).toBe(33);
  const config = JSON.stringify({ optional: [{ name: "SENTRY_DSN", reason: "Only used in production" }] });
  const report = await run(code, values, {}, { "honest-errors.config.json": config });
  expect(report.score).toBe(100);
  expect(report.optional).toEqual([{ setting: "SENTRY_DSN", mistakes: [], reason: "Only used in production" }]);
  const some = JSON.stringify({ optional: [{ name: "SENTRY_DSN", reason: "Only used in production", mistakes: ["missing", "empty"] }] });
  expect(verdicts(await run(code, values, {}, { "honest-errors.config.json": some }))).toEqual({ "A_KEY missing": "clear", "A_KEY empty": "clear", "SENTRY_DSN wrong type": "vague", "SENTRY_DSN nothing listening": "vague" });
});

test("F8: unknown optional names get a note even when only one setting is checked", async () => {
  const optional = ["SENTRY_DNS", "SENTRY_DSN", "OLD_KEY", "OLD_KEY"].map((name) => ({ name, reason: "Production only" }));
  const report = await run(needs("A_KEY", "SENTRY_DSN"), { A_KEY: "x", SENTRY_DSN: "y" }, { settings: ["A_KEY"], only: ["missing"] }, {
    "honest-errors.config.json": JSON.stringify({ optional }),
  });
  expect(report.score).toBe(100);
  expect(report.notes.filter((note) => note.includes('"optional"'))).toEqual([
    'SENTRY_DNS is listed in "optional", but was not found in the example file, the code or the file with settings',
    'OLD_KEY is listed in "optional", but was not found in the example file, the code or the file with settings',
  ]);
});

test("F8: settings in the base or without a value are still known", async () => {
  const optional = ["OLD_KEY", "UNSET_KEY", "TYPO"].map((name) => ({ name, reason: "Production only" }));
  const dir = folder({ "app.mjs": needs("OLD_KEY"), "honest-errors.config.json": JSON.stringify({ optional }) });
  git(dir, "init", "--quiet");
  const base = commit(dir, "first");
  write(dir, { "app.mjs": needs("OLD_KEY", "UNSET_KEY"), ".env.test": env({ OLD_KEY: "x", UNSET_KEY: "" }) });
  const report = await check({ dir, base, command: "node app.mjs", envFile: ".env.test" });
  expect(report.unset).toEqual(["UNSET_KEY"]);
  expect(report.notes).toEqual(['TYPO is listed in "optional", but was not found in the example file, the code or the file with settings']);
});

test("a missing setting with a default does not count, and is listed", async () => {
  const code = `${needs("A_KEY")}const size = Number(process.env.POOL_SIZE ?? 10);\nif (Number.isNaN(size)) { console.error("POOL_SIZE must be a number"); process.exit(1); }`;
  const report = await run(code, { A_KEY: "x", POOL_SIZE: "5" });
  expect(verdicts(report)).toEqual({ "A_KEY missing": "clear", "A_KEY empty": "clear", "POOL_SIZE empty": "silent", "POOL_SIZE wrong type": "clear" });
  expect(report.startsWithout).toEqual(["POOL_SIZE"]);
  expect(report.score).toBe(100);
  expect(text(report)).toContain("Score 100: 3 of 3 setup mistakes explain themselves. 1 more is silent");
  const dir = folder({ "app.mjs": code, ".env.test": env({ A_KEY: "x", POOL_SIZE: "5" }) });
  const { code: exit, stdout } = await cli(["-e", ".env.test", "-o", "missing", "-s", "POOL_SIZE", "--", "node app.mjs"], dir);
  expect(stdout).toContain("No message to judge: the app always starts and says nothing");
  expect(stdout).toContain("Starts without: POOL_SIZE. It does not count when missing. Check that it has a good default");
  expect(exit).toBe(0);
});

test("an app that never complains has no score", async () => {
  const dir = folder({ "app.mjs": "", ".env.test": env({ A_KEY: "x", POOL_SIZE: "5" }) });
  const { code, stdout } = await cli(["-e", ".env.test", "-f", "json", "--", "node app.mjs"], dir);
  expect(JSON.parse(stdout)).toMatchObject({ score: null, counts: { silent: 3 }, startsWithout: ["A_KEY", "POOL_SIZE"] });
  expect(code).toBe(0);
});

test("an app that starts but gives another answer did not start as if nothing happened", async () => {
  const port = await freePort();
  const code = `import http from "node:http";\nhttp.createServer((request, response) => { response.statusCode = request.url === (process.env.PATH_PREFIX ?? "") + "/health" ? 200 : 404; response.end(); }).listen(${port}, "127.0.0.1");`;
  const { results, startsWithout } = await run(code, { PATH_PREFIX: "/notes" }, { ready: { url: `http://127.0.0.1:${port}/notes/health` }, seconds: 10, only: ["missing"] });
  expect(startsWithout).toEqual([]);
  expect(results).toMatchObject([{ verdict: "silent", started: true, reason: `The app starts and says nothing, but http://127.0.0.1:${port}***/health answers with status 404 instead of 200` }]);
});

test("an error that a started app prints only once is not a finding", async () => {
  const code = (when: string): string => `import { existsSync, writeFileSync } from "node:fs";\nif (!process.env.A_KEY && ${when}) { writeFileSync("seen", ""); console.error("Error: connection lost"); }`;
  const [once, always] = [await run(code('!existsSync("seen")'), { A_KEY: "x" }), await run(code("true"), { A_KEY: "x" })];
  expect([verdicts(once), once.startsWithout, once.starts]).toEqual([{ "A_KEY empty": "silent" }, ["A_KEY"], 5]);
  expect([verdicts(always), always.starts]).toEqual([{ "A_KEY missing": "vague", "A_KEY empty": "vague" }, 6]);
});

test("F9: the exit code follows the lowest score", async () => {
  const dir = folder({ "app.mjs": `${needs("A_KEY", "B_KEY", "C_KEY", "D_KEY")}if (!process.env.E_KEY) process.exit(1);`, ".env.test": env({ A_KEY: "a", B_KEY: "b", C_KEY: "c", D_KEY: "d", E_KEY: "e" }) });
  const codes = await Promise.all([["--min", "80"], ["--min", "81"], []].map(async (more) => (await cli(["-e", ".env.test", "-o", "missing", ...more, "--", "node app.mjs"], dir)).code));
  expect(codes).toEqual([0, 1, 1]);
});

test("F10: the plugin for a broken JSON file works", async () => {
  const code = 'import { readFileSync } from "node:fs";\nJSON.parse(readFileSync(process.env.RULES_FILE, "utf8"));';
  const report = await run(code, { RULES_FILE: "rules.json" }, { plugins: [plugin as Mistake], only: ["broken JSON file"] }, { "rules.json": "{}" });
  expect(verdicts(report)).toEqual({ "RULES_FILE broken JSON file": "vague" });
  expect(report.results[0]!.message).toContain("SyntaxError");
});

test("F10: the plugin for a missing file works and ignores URL paths", async () => {
  const missing = missingFilePlugin as Mistake;
  expect(missing.appliesTo({ name: "TLS_CERT", value: "./certs/dev.pem" }, {})).toBe(true);
  expect(missing.appliesTo({ name: "TLS_CERT", value: "C:\\certs\\dev.pem" }, {})).toBe(true);
  expect(missing.appliesTo({ name: "API_PATH", value: "/api/v1" }, {})).toBe(false);
  expect(missing.appliesTo({ name: "CONFIG_URL", value: "https://example.org/config.json" }, {})).toBe(false);
  expect(missing.appliesTo({ name: "DATABASE_URL", value: "file:./dev.db" }, {})).toBe(false);
  expect(missing.appliesTo({ name: "CONFIG_URI", value: "file:./config.json" }, {})).toBe(false);
  expect(missing.appliesTo({ name: "LOG_FILE", value: "./app.log" }, {})).toBe(false);
  expect(missing.appliesTo({ name: "DB_PATH", value: "./data.sqlite" }, {})).toBe(false);

  const code = 'import { readFileSync } from "node:fs";\nreadFileSync(process.env.TLS_CERT, "utf8");';
  const report = await run(
    code,
    { TLS_CERT: "dev.pem" },
    { plugins: [missing], only: ["missing file"] },
    { "dev.pem": "stub cert" },
  );
  expect(verdicts(report)).toEqual({ "TLS_CERT missing file": "partly" });
  expect(report.results[0]!.message).toContain("missing-file.pem");
});
