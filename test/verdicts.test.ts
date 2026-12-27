// The promises of the tool, F1 to F5, with real apps.
import { readdirSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { check, type Mistake } from "../dist/index.js";
// @ts-expect-error A plugin can be plain JavaScript, without types.
import plugin from "../examples/broken-json-plugin.mjs";
import { cli, env, folder, freePort, listener, needs, readText, run, verdicts } from "./fixture.js";

test("F1: an app that is already broken stops the check with exit code 2", async () => {
  const dir = folder({ "app.mjs": 'console.error("database is down"); process.exit(3);', ".env.test": "A_KEY=1\n" });
  const { code, stdout, stderr } = await cli(["-e", ".env.test", "--", "node", "app.mjs"], dir);
  expect(code).toBe(2);
  expect(stdout).toBe("");
  expect(stderr).toContain("ended with code 3. Nothing was checked");
  expect(stderr).toContain("database is down");
});

test("F1: a server without a way to see that it is ready gets advice", async () => {
  await expect(run("setInterval(() => {}, 1000)", { A_KEY: "x" }, { seconds: 2 })).rejects.toThrow(/still running after 2 seconds.*--url/s);
});

test("F1: an app that no longer starts after the check makes the results worthless", async () => {
  const code = 'import { existsSync, writeFileSync } from "node:fs";\nif (existsSync("broken")) throw new Error("state is broken");\nif (!process.env.A_KEY) writeFileSync("broken", "");';
  await expect(run(code, { A_KEY: "x" })).rejects.toThrow(/not after it.*state is broken/s);
});

test("F2: settings come from the example file and from the code", async () => {
  const report = await run(needs("ONLY_IN_CODE"), { ONLY_IN_CODE: "x", ONLY_IN_EXAMPLE: "y" }, {}, { ".env.example": "ONLY_IN_EXAMPLE=\nWITHOUT_VALUE=\n" });
  expect([...new Set(report.results.map(({ setting }) => setting))].sort()).toEqual(["ONLY_IN_CODE", "ONLY_IN_EXAMPLE"]);
  expect(report.unset).toEqual(["WITHOUT_VALUE"]);
});

test("F3: every start differs from the normal one by one value", async () => {
  const dir = folder({
    "app.mjs": 'import { writeFileSync } from "node:fs";\nwriteFileSync(`runs/${process.hrtime.bigint()}.json`, JSON.stringify(process.env));',
    ".env.test": env({ A_PORT: "5432", B_URL: "http://localhost:9000/x", C_KEY: "abc" }),
    "runs/.keep": "",
  });
  const report = await check({ dir, command: "node app.mjs", envFile: ".env.test" });
  const runs = readdirSync(path.join(dir, "runs")).filter((name) => name.endsWith(".json")).sort((a, b) => (BigInt(a.slice(0, -5)) < BigInt(b.slice(0, -5)) ? -1 : 1)).map((name) => JSON.parse(readText(path.join(dir, "runs", name))) as Record<string, string>);
  expect(runs).toHaveLength(report.starts);
  const [healthy, ...others] = runs;
  const differences = others.map((one) => Object.keys({ ...healthy, ...one }).filter((name) => healthy![name] !== one[name]));
  expect(differences.pop()).toEqual([]);
  expect(differences.map((names) => names.length)).toEqual(differences.map(() => 1));
  expect(differences).toHaveLength(10);
});

test("F3: a plugin may not change a second setting", async () => {
  const greedy: Mistake = { name: "greedy", appliesTo: () => true, break: () => ({}), clues: () => [] };
  await expect(run(needs("A_KEY"), { A_KEY: "x" }, { plugins: [greedy], only: ["greedy"] })).rejects.toThrow('"greedy" must change A_KEY and nothing else');
});

test("F4: the sample app has a case for each verdict", async () => {
  const [port, database] = [await freePort(), await listener()];
  const sample = path.resolve(import.meta.dirname, "../sample-app");
  const values = readText(path.join(sample, ".env.test")).replace("4600", String(port)).replace("4601", String(database));
  const dir = folder({ "server.mjs": readText(path.join(sample, "server.mjs")), ".env.example": readText(path.join(sample, ".env.example")), ".env.test": values });
  const report = await check({ dir, command: "node server.mjs", envFile: ".env.test", ready: { url: `http://localhost:${port}` }, seconds: 10, settings: ["API_KEY", "DB_PORT", "SMTP_HOST", "QUEUE_URL"] });
  expect(verdicts(report)).toMatchObject({
    "DB_PORT missing": "vague",
    "QUEUE_URL missing": "stuck",
    "SMTP_HOST empty": "silent",
    "DB_PORT nothing listening": "partly",
    "API_KEY missing": "clear",
  });
  expect(report.startsWithout).toEqual(["SMTP_HOST"]);
  expect(report.results.find(({ setting }) => setting === "DB_PORT")!.message).toBe("RangeError [ERR_SOCKET_BAD_PORT]: Port should be >= 0 and < 65536. Received type number (NaN).");
});

test("F5: an app that prints all its settings is not clear for that reason", async () => {
  const code = 'const { DB_PORT, A_KEY } = process.env;\nconsole.log("DB_PORT =", DB_PORT);\nconsole.log({ DB_PORT, A_KEY });\nconsole.log(JSON.stringify({ level: 30, time: Date.now(), config: { DB_PORT, A_KEY } }));\nif (!DB_PORT || !A_KEY) throw new Error("bad config");';
  const report = await run(code, { DB_PORT: "5432", A_KEY: "some-key" });
  expect(verdicts(report)).toEqual({ "DB_PORT missing": "vague", "DB_PORT empty": "vague", "DB_PORT wrong type": "silent", "DB_PORT nothing listening": "silent", "A_KEY missing": "vague", "A_KEY empty": "vague" });
});

test("F5: an app that answers every mistake with the full list of settings is only partly clear", async () => {
  const code = 'const { A_KEY, B_KEY } = process.env;\nif (!A_KEY || !B_KEY) { console.error("Bad setup. Set A_KEY and B_KEY"); process.exit(1); }';
  const { results, score } = await run(code, { A_KEY: "x", B_KEY: "y" }, { only: ["missing"] });
  expect(results.map(({ setting, verdict, reason }) => [setting, verdict, reason])).toEqual([
    ["A_KEY", "partly", "Names A_KEY, but says the same when B_KEY is wrong"],
    ["B_KEY", "partly", "Names B_KEY, but says the same when A_KEY is wrong"],
  ]);
  expect(score).toBe(50);
});
