# honest-errors

Break your app's setup on purpose, one setting at a time, and check whether the error names the cause.

You start a project and see `Port should be >= 0 and < 65536. Received type number (NaN)`. The real cause is that `DB_PORT` is missing, but nothing says so. Whoever wrote the app knows that. Everybody else loses an hour.

```
$ npx honest-errors

Score 27: 2 of 11 setup mistakes explain themselves, 2 partly. 5 more are silent

  Vague   DB_PORT missing, wrong type
          | RangeError [ERR_SOCKET_BAD_PORT]: Port should be >= 0 and < 65536. Received type number (NaN).
          Never mentions DB_PORT
          server.mjs:6

  Stuck   QUEUE_URL missing, empty
          Neither starts nor fails within 4 seconds. Never mentions QUEUE_URL
          server.mjs:6

  Silent  SMTP_HOST empty, nothing listening
          The app starts as if nothing happened
          server.mjs:6

  Partly  DB_PORT nothing listening
          | Error: connect ECONNREFUSED 127.0.0.1:1
          Shows the broken value, but never mentions DB_PORT
          server.mjs:6

  Clear   API_KEY missing, empty
          | Missing environment variable: API_KEY

Starts without: DB_HOST, SMTP_HOST. They do not count when missing. Check that each one has a good default
```

This is a part of the output for the app in [`sample-app`](sample-app/server.mjs), which has one mistake of each kind. In a copy of this repo, `npm run sample` shows all of it. The app can be written in any language. `honest-errors` only starts it and reads what it prints.

**Your app really runs, many times.** Use test settings, never those of the real app. Files such as `.env.production` are refused.

## Use it

You need Node 22.12 or newer.

```sh
# A server: say how to see that it is ready
npx honest-errors --url http://localhost:3000/health --env-file .env.test -- npm start
npx honest-errors --line "Listening on" --env-file .env.test -- python main.py

# A command that ends: it has to end with code 0
npx honest-errors --env-file .env.test -- node import.js
```

`.env.test` has the settings of a start that works. Everything that the app needs then, such as a database, has to be there. If the app does not start with these settings, the check stops with exit code 2 and shows why.

| Option | Meaning |
|---|---|
| `-u, --url` | The app has started when this address answers. `http://`, `https://` or `tcp://` |
| `-l, --line` | The app has started when it prints this text |
| `-e, --env-file` | Settings for a normal start |
| `-s, --setting` | Only check this setting, for example while you improve its message |
| `-o, --only` | Only this mistake: `missing`, `empty`, `"wrong type"` or `"nothing listening"` |
| `-b, --base` | Only settings that are new since this branch, tag or commit |
| `-m, --min` | The lowest score that is accepted. Default: 100 |
| `-t, --seconds` | Time limit for each start. Default: 3 times what the app needs, and at least 10 |
| `-j, --jobs` | Starts at the same time, for apps without a fixed port |
| `-d, --dir` | The folder of the app |
| `-p, --plugin` | More kinds of mistakes. See [Writing a plugin](docs/plugins.md) |
| `-f, --format` | `text`, `json`, or `github` (job summary and pull request comment) |

The exit code is 0 when the score is high enough, 1 when it is not, and 2 when the check could not finish. JSON output follows [`schema/report.schema.json`](schema/report.schema.json).

## What it does

1. **Starts the app normally**, to know what a healthy start looks like.
2. **Finds the settings.** Names come from `.env.example`, `.env`, the file with settings, and the code: JavaScript, TypeScript, Python, Go, Ruby, PHP, Java, Kotlin, Rust, C# and Elixir. System names such as `PATH` and `NODE_ENV` are left out.
3. **Breaks one setting, and starts the app again.** Everything else stays the same.

   | Mistake | For |
   |---|---|
   | Missing | Every setting |
   | Empty | Every setting |
   | Wrong type | Numbers and addresses |
   | Nothing listening | Hosts, ports and addresses, but not those of the app itself, such as `CORS_ORIGIN` |

4. **Reads what the app says.**

   | Verdict | |
   |---|---|
   | **Clear** | It names the setting |
   | **Partly** | It shows the broken value, uses another name such as `dbPort`, `--db-port` or "DB port", or says the same for another setting. Counts as half |
   | **Vague** | It fails or prints an error, and nothing points to the setting |
   | **Silent** | It starts and says nothing. Listed, but does not count |
   | **Stuck** | It neither starts nor fails |

5. **Starts the app normally once more.** If that fails, something else went wrong in between, and there is no result.

What the app also prints when it is healthy does not count, so listing all settings at the start does not help the score. A name in a stack trace or in a path does not count either.

**The score is about messages: when the app complains, does it name the setting?** So "Silent" does not count, and an app that never complains has no score. Read the silent results too. When the app starts as usual without a setting, that setting is listed under "Starts without". A missing mail server can be a good default, or a problem that shows up later.

After each start, the app and everything it started are stopped. On Linux and macOS, the app first gets up to 10 seconds to clean up.

## Config

`honest-errors.config.json` in the folder of the app. With it, `npx honest-errors` is enough.

```json
{
  "start": "npm start",
  "ready": { "url": "http://localhost:3000/health", "seconds": 20 },
  "envFile": ".env.test",
  "optional": [{ "name": "SENTRY_DSN", "reason": "Only used in production" }],
  "min": 80
}
```

**Some settings need no check.** List them under `optional`, with the reason. They are then not tried and do not count. With `"mistakes": ["missing", "empty"]`, only these are left out, so a wrong value is still tried.

## In GitHub Actions

```yaml
name: Setup errors
on: pull_request
permissions:
  contents: read
  pull-requests: write
jobs:
  honest-errors:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version: 24
      - run: npm ci
      - run: npx honest-errors --format github --base ${{ github.event.pull_request.base.sha }}
        env:
          GITHUB_TOKEN: ${{ github.token }}
```

With `--base`, only settings that the pull request adds are checked, which is fast. Leave it out to check all of them. One comment is kept up to date, and none is made when the score is high enough. Pull requests from forks may not write comments, so for those the result is in the job summary only. Use the `pull_request` trigger; `pull_request_target` is refused.

## Real values stay hidden

Real values are replaced by `***`, also parts of them such as the password in an address. Harmless ones stay readable: `true`, `3000`, `localhost`. Shortened ones such as `sk-12...89` are hidden too. An app that changes a secret in another way before it prints it can still show it. Read the output before you post it.

## Limits

- **Naming the setting does not make a message good.** The score measures this one thing.
- Only the start is checked. An error that comes with the first request is "Silent". So a high score does not mean that the app checks all its settings.
- An app that reads `.env` by itself, also from a folder above, fills in a missing setting again. If it then starts, "missing" is not judged. "Empty" still works, unless the app fills in empty settings too, or lets the file win over the environment. To check such an app, move the file away and use `--env-file`.
- An app that starts and prints an error is started once more. The error only counts when it comes again.
- Messages that only go to a log file are not seen.
- Each mistake is one start. 20 settings are about 60 starts. `--only missing` is the fastest useful check.
- On Linux and macOS, a program that leaves its group **and** clears its environment is not stopped.
- On Windows, an app is always stopped by force. If it leaves a lock behind, it can refuse the next start. When the last normal start fails for that reason, there is no result.
- Where Windows does not allow PowerShell scripts, a program that outlives the app may not be stopped. The report then says so.

## Other work

[ConfErr](https://dslab.epfl.ch/research/conferr/) (2008) and [ConfDiagDetector](https://homes.cs.washington.edu/~mernst/pubs/inadequate-diagnostics-issta2015.pdf) (2015) are research tools with the same idea, for config files and for Java. To *write* good messages, use a library that checks the settings at the start, such as [Zod](https://zod.dev), [envalid](https://github.com/af/envalid) or [pydantic-settings](https://github.com/pydantic/pydantic-settings).

## Contributing

Bug reports, ideas and plugins are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

[MIT](LICENSE)
