// What the tool does with other setups.
import path from "node:path";
import { Ajv } from "ajv";
import { expect, test } from "vitest";
import { check } from "../dist/index.js";
import { cli, commit, env, folder, git, needs, readText, run, verdicts, write } from "./fixture.js";

test("an app that reads .env by itself: missing is not judged, and empty is tried as well", async () => {
  const code = 'try { process.loadEnvFile(".env"); } catch {}\n' + needs("A_KEY");
  const report = await check({ dir: folder({ "app.mjs": code, ".env": "A_KEY=from-file\n" }), command: "node app.mjs", only: ["missing"] });
  expect(verdicts(report)).toEqual({ "A_KEY empty": "clear" });
  expect(report.unsure).toEqual([{ setting: "A_KEY", mistake: "missing", reason: "The app can read it from .env by itself, so it cannot be missing" }]);
});

test("a .env file that wins over the environment is noticed", async () => {
  const code = 'import { readFileSync } from "node:fs";\nimport { parseEnv } from "node:util";\nObject.assign(process.env, parseEnv(readFileSync(".env", "utf8")));\n' + needs("A_KEY", "B_KEY");
  const report = await check({ dir: folder({ "app.mjs": code, ".env": "A_KEY=1\nB_KEY=2\n" }), command: "node app.mjs" });
  expect(report.counts.silent).toBe(report.results.length);
  expect(report.notes.join()).toContain("these results are wrong");
});

test("when nothing could be judged, the exit code says that the check did not finish", async () => {
  const dir = folder({ "app.mjs": 'process.loadEnvFile(".env");', ".env": "A_KEY=1\n", "honest-errors.config.json": '{ "optional": [{ "name": "A_KEY", "reason": "x", "mistakes": ["empty", "wrong type"] }] }' });
  const { code, stdout } = await cli(["--", "node app.mjs"], dir);
  expect(stdout).toContain("Nothing could be judged");
  expect(code).toBe(2);
});

test("--base only checks new settings", async () => {
  const dir = folder({ "app.mjs": needs("OLD_KEY"), ".env.test": env({ OLD_KEY: "a", NEW_KEY: "b" }) });
  git(dir, "init", "--quiet", "-b", "main");
  const first = commit(dir, "first");
  const options = { dir, command: "node app.mjs", envFile: ".env.test", base: "main" };
  write(dir, { "app.mjs": needs("OLD_KEY") + "process.env.NEW_KEY;\n" });
  const report = await check(options);
  expect(report.base).toBe(first);
  expect(verdicts(report)).toEqual({ "NEW_KEY missing": "silent", "NEW_KEY empty": "silent" });
  commit(dir, "second");
  const same = await cli(["-e", ".env.test", "-b", "main", "--", "node app.mjs"], dir);
  expect([same.code, same.stdout.trim()]).toEqual([0, "No new settings to check"]);
});

test("settings of the real app are refused", async () => {
  const dir = folder({ "app.mjs": "", ".env.production": "A_KEY=1\n" });
  for (const file of [".env.production", ".env.prod.local"]) await expect(check({ dir, command: "node app.mjs", envFile: file })).rejects.toThrow("use test settings");
  expect((await cli(["--", "node app.mjs"], dir, { NODE_ENV: "production" })).code).toBe(2);
});

test("several starts at once give the same result", async () => {
  const values = Object.fromEntries("ABCDEFGH".split("").map((letter) => [`${letter}_KEY`, letter]));
  const code = needs("A_KEY", "B_KEY", "C_KEY", "D_KEY");
  const [one, four] = [await run(code, values), await run(code, values, { jobs: 4 })];
  expect(four).toEqual(one);
  await expect(run(code, values, { jobs: 2, ready: { url: "http://localhost:1234" } })).rejects.toThrow("only one start at a time");
});

test("the JSON output follows the schema", async () => {
  const validate = new Ajv().compile(JSON.parse(readText(path.resolve(import.meta.dirname, "../schema/report.schema.json"))));
  const dir = folder({ "app.mjs": needs("A_KEY"), ".env.test": env({ A_KEY: "x", B_URL: "http://x.example" }), ".env.example": "NOT_SET=\n" });
  const { stdout } = await cli(["-e", ".env.test", "-f", "json", "--", "node", "app.mjs"], dir);
  expect(validate(JSON.parse(stdout)), JSON.stringify(validate.errors)).toBe(true);
});
