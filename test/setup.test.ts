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
  const dir = folder({ "app.mjs": code, ".env": "A_KEY=1\nB_KEY=2\n" });
  const report = await check({ dir, command: "node app.mjs" });
  expect([report.results, report.startsWithout]).toEqual([[], []]);
  expect(report.unsure.find(({ mistake }) => mistake === "wrong type")?.reason).toBe("The app can read it from .env by itself, so perhaps that file wins over the environment, and nothing was broken");
  expect((await cli(["--", "node app.mjs"], dir)).code).toBe(2);
});

test("a .env file in the folder above is noticed, up to the Git repo", async () => {
  const reads = (more: string): string => `import { readFileSync } from "node:fs";\nimport { parseEnv } from "node:util";\nconst file = parseEnv(readFileSync("../.env", "utf8"));\nconst key = process.env.A_KEY ${more} file.A_KEY;\nif (!key) { console.error("A_KEY is required"); process.exit(1); }`;
  const checkIn = async (more: string) => {
    const dir = folder({ ".env": "A_KEY=from-above\nOF_ANOTHER_APP=1\n", "backend/app.mjs": reads(more), "backend/.env.test": "A_KEY=x\n" });
    git(dir, "init", "--quiet", "-b", "main");
    return check({ dir: path.join(dir, "backend"), command: "node app.mjs", envFile: ".env.test" });
  };
  const reason = (end: string): string => `The app can read it from ../.env by itself, so perhaps it was not ${end}`;
  const [fills, keeps] = [await checkIn("||"), await checkIn("??")];
  expect([fills.results, fills.startsWithout]).toEqual([[], []]);
  expect(fills.unsure).toEqual([{ setting: "A_KEY", mistake: "missing", reason: reason("missing") }, { setting: "A_KEY", mistake: "empty", reason: reason("empty") }]);
  expect(verdicts(keeps)).toEqual({ "A_KEY empty": "clear" });
  expect(keeps.unsure).toEqual([{ setting: "A_KEY", mistake: "missing", reason: reason("missing") }]);
});

test("without Git, folders inside are read too", async () => {
  const dir = folder({ "app.mjs": 'import "./src/config/env.mjs";', "src/config/env.mjs": needs("DEEP_KEY"), "node_modules/x/index.js": "process.env.NOT_MINE", ".env.test": env({ DEEP_KEY: "x", NOT_MINE: "y" }) });
  const inCode = (await check({ dir, command: "node app.mjs", envFile: ".env.test" })).results.filter(({ file }) => file).map(({ setting, file }) => `${setting} ${file}`);
  expect([...new Set(inCode)]).toEqual(["DEEP_KEY src/config/env.mjs"]);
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
  expect(verdicts(report)).toEqual({ "NEW_KEY empty": "silent" });
  expect(report.startsWithout).toEqual(["NEW_KEY"]);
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
