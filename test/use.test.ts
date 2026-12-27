// The promises of the tool, F6 and F8 to F10, with real apps. F7 is in processes.test.ts.
import { expect, test } from "vitest";
import { type Mistake } from "../dist/index.js";
// @ts-expect-error A plugin can be plain JavaScript, without types.
import plugin from "../examples/broken-json-plugin.mjs";
import { cli, env, folder, needs, run, verdicts } from "./fixture.js";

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
  const [code, values] = [needs("A_KEY"), { A_KEY: "x", SENTRY_DSN: "https://key@sentry.example.com/1" }];
  expect((await run(code, values)).score).toBe(33);
  const config = JSON.stringify({ optional: [{ name: "SENTRY_DSN", reason: "Only used in production" }] });
  const report = await run(code, values, {}, { "honest-errors.config.json": config });
  expect(report.score).toBe(100);
  expect(report.optional).toEqual([{ setting: "SENTRY_DSN", mistakes: [], reason: "Only used in production" }]);
  const some = JSON.stringify({ optional: [{ name: "SENTRY_DSN", reason: "Only used in production", mistakes: ["missing", "empty"] }] });
  expect(verdicts(await run(code, values, {}, { "honest-errors.config.json": some }))).toEqual({ "A_KEY missing": "clear", "A_KEY empty": "clear", "SENTRY_DSN wrong type": "silent", "SENTRY_DSN nothing listening": "silent" });
});

test("F9: the exit code follows the lowest score", async () => {
  const dir = folder({ "app.mjs": needs("A_KEY", "B_KEY", "C_KEY", "D_KEY"), ".env.test": env({ A_KEY: "a", B_KEY: "b", C_KEY: "c", D_KEY: "d", E_KEY: "e" }) });
  const codes = await Promise.all([["--min", "80"], ["--min", "81"], []].map(async (more) => (await cli(["-e", ".env.test", "-o", "missing", ...more, "--", "node app.mjs"], dir)).code));
  expect(codes).toEqual([0, 1, 1]);
});

test("F10: the plugin for a broken JSON file works", async () => {
  const code = 'import { readFileSync } from "node:fs";\nJSON.parse(readFileSync(process.env.RULES_FILE, "utf8"));';
  const report = await run(code, { RULES_FILE: "rules.json" }, { plugins: [plugin as Mistake], only: ["broken JSON file"] }, { "rules.json": "{}" });
  expect(verdicts(report)).toEqual({ "RULES_FILE broken JSON file": "vague" });
  expect(report.results[0]!.message).toContain("SyntaxError");
});
