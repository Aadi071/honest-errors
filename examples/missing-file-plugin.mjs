// A setting that holds the path of a file: what does the app say when that file does not exist?
import path from "node:path";

const MISSING_NAME = "missing-file";
const URL_PREFIX = /^[a-z][a-z0-9+.-]*:\/\//i;
const FILE_EXT = /\.(?:pem|crt|cer|key|p12|pfx|json|ya?ml|toml|ini|cfg|conf|env|xml|csv|txt|sqlite3?|db|log|wasm)$/i;

export default {
  name: "missing file",
  appliesTo: ({ value }) => {
    if (!value || URL_PREFIX.test(value) || value.startsWith("//") || /[?#]/.test(value)) return false;
    return FILE_EXT.test(value);
  },
  break(env, { name, value }, folder) {
    // Never delete or move a real file. Point the setting to a name that does not exist in the temporary folder.
    const file = path.join(folder, `${MISSING_NAME}${path.extname(value)}`);
    return { ...env, [name]: file };
  },
  clues: (_setting, broken) => [broken ? path.basename(broken) : MISSING_NAME],
};
