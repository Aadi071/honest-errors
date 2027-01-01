# Writing a plugin

A plugin adds one more way to break a setting. It is a module whose default export is a mistake, or a list of them. Use it with `--plugin ./my-plugin.mjs`. It runs with the rights of the command, so only use plugins that you trust.

```ts
interface Mistake {
  name: string;
  appliesTo(setting: Setting, about: About): boolean;
  break(env: Record<string, string>, setting: Setting, folder: string): Record<string, string>;
  clues(setting: Setting, broken: string | undefined): string[];
}

interface Setting {
  name: string;
  value: string; // in a normal start
  file?: string; // where the code uses it
  line?: number;
}

interface About {
  url?: string; // the address that answers when the app has started
  prefix?: string; // what most names begin with, such as SHOP in SHOP_PORT
}
```

**`name`** is shown in the report, and can be used with `--only` and in the config file.

**`appliesTo`** says which settings can have this mistake. Each one costs a start of the app, so be strict.

**`break`** returns the settings for one start. Exactly one may differ from `env`: the one it was asked to break. Otherwise the check stops, because the result would say nothing about that setting. For files, use `folder`. It is temporary, and removed after the check. Never change a real file of the app.

**`clues`** returns words that show that a message is about this mistake, such as the name of the broken file. A message with a clue, but without the name of the setting, is "Partly".

[`examples/broken-json-plugin.mjs`](../examples/broken-json-plugin.mjs) is a small, complete example. [`examples/missing-file-plugin.mjs`](../examples/missing-file-plugin.mjs) checks settings that point to a file when that file does not exist.
