// A setting that holds the path of a JSON file: what does the app say when that file is broken?
import { writeFileSync } from "node:fs";
import path from "node:path";

export default {
  name: "broken JSON file",
  appliesTo: ({ value }) => value.endsWith(".json"),
  break(env, { name }, folder) {
    // The real file stays as it is. The setting points to a broken one for this run.
    const file = path.join(folder, "broken-file.json");
    writeFileSync(file, '{ "half": ');
    return { ...env, [name]: file };
  },
  clues: () => ["broken-file.json"],
};
