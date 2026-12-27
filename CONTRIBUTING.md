# Contributing

Thank you for helping. Small pull requests are the easiest to review.

## Set up

```sh
npm ci
npm test
npm run typecheck
npm run sample        # checks the app in sample-app
```

Tests and type checks build first, because the tests run the built code. The tests start small apps several hundred times, so they take a minute or two.

## The two rules

**Never say more than was seen.** When something else could explain a result, it is "Not judged" and does not count.

**Leave nothing running.** Whatever the app does, everything it started has to be stopped, also when the check fails or is interrupted.

## Where things are

| File | Job |
|---|---|
| `src/run.ts` | The steps of a check, in order |
| `src/settings.ts` | Finds the names of settings in code and example files |
| `src/mistakes.ts` | The ways to break a setting |
| `src/start.ts` | One start: ready, failed, or neither |
| `src/launch.ts` | Starts the app, and stops everything that it started |
| `src/gate.ts`, `windows/job.ps1` | The same for Windows, with a job object |
| `src/judge.ts` | Decides whether the app named the setting |
| `src/values.ts` | Reads addresses, and hides real values |
| `src/config.ts` | The config file |
| `src/git.ts` | Files of the folder, and of the commit for `--base` |
| `src/report.ts`, `src/github.ts` | Text, comment and job summary |

## Tests

`test/verdicts.test.ts` and `test/use.test.ts` have the promises of the tool, with real apps. `test/processes.test.ts` checks that nothing keeps running. `test/unit.test.ts` has the details, and runs in memory. A bug fix needs a test that fails without it.

## Good first contributions

- A verdict that is wrong. The output of the app is enough to start with
- Another way in which code reads a setting, for `LANGUAGES` in `src/settings.ts`
- Stack traces of another language, for `read` in `src/judge.ts`
- A [plugin](docs/plugins.md) for another mistake, such as a missing file or a folder without rights
