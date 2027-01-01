import path from "node:path";
import picomatch from "picomatch";

/** Where a setting is named. */
export interface Place {
  file: string;
  line: number;
}

const EXAMPLES = /^(\.?env[._-](example|sample|template|tpl|dist|defaults?)|\.?(example|sample|template|tpl)\.env|\.env\.\w+\.(example|sample)|\.env\.(example|sample|template|tpl)\.local)$/i;

/** Set by the system, a shell, a package manager or CI. Nobody writes these in a setup guide. */
const SYSTEM = new RegExp(
  `^(${[
    "PATH|HOME|USER|USERNAME|LOGNAME|SHELL|PWD|OLDPWD|HOSTNAME|LANG|LANGUAGE|LC_\\w+|TERM|TERM_\\w+|COLORTERM|TZ|EDITOR|VISUAL|PAGER|DISPLAY|TMPDIR|TEMP|TMP|SHLVL|COLUMNS|LINES",
    "XDG_\\w+|SSH_\\w+|OS|COMSPEC|PATHEXT|SYSTEMROOT|SYSTEMDRIVE|WINDIR|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES|USERPROFILE|HOMEDRIVE|HOMEPATH|PROCESSOR_\\w+|NUMBER_OF_PROCESSORS",
    "CI|GITHUB_(ACTIONS?|ACTOR|BASE_REF|ENV|EVENT_\\w+|HEAD_REF|JOB|OUTPUT|PATH|REF|REF_NAME|REPOSITORY|RUN_\\w+|SHA|STEP_SUMMARY|WORKFLOW|WORKSPACE)|RUNNER_\\w+|GITLAB_CI|CIRCLECI|TRAVIS",
    "NODE_ENV|NODE_OPTIONS|NODE_PATH|NODE_DEBUG|NODE_V8_COVERAGE|NPM_\\w+|INIT_CWD|NEXT_RUNTIME|NO_COLOR|FORCE_COLOR|PYTHON[A-Z]\\w*|VIRTUAL_ENV|CONDA_\\w+|GOPATH|GOROOT|GOOS|GOARCH|JAVA_HOME|VITEST\\w*|JEST_WORKER_ID|HONEST_ERRORS",
  ].join("|")})$`,
  "i",
);

const NAME = "([A-Z][A-Z0-9_]+)";
const QUOTED = `\\(\\s*["'\`]${NAME}["'\`]`;
const JS = [
  String.raw`\b(?:process|Bun|import\.meta)\.env(?:\.|\?\.)${NAME}\b`,
  String.raw`\b(?:process|Bun|import\.meta)\.env(?:\?\.)?\[\s*["'\`]${NAME}["'\`]\s*\]`,
  String.raw`\bDeno\.env\.get${QUOTED}`,
  // NestJS and similar
  String.raw`\b[cC]onfig(?:Service)?\.(?:get|getOrThrow)(?:<[^>()]*>)?${QUOTED}`,
];
/** Python's decouple and environs, Laravel, and Prisma's schema. */
const HELPER = String.raw`(?<![\w.])env(?:\.\w+)?${QUOTED}`;
const JVM = [String.raw`\bSystem\.getenv${QUOTED}`, String.raw`\bSystem\.getenv\(\)\s*(?:\.get${QUOTED}|\[\s*"${NAME}"\s*\])`];
const HOLES = [String.raw`\$\{${NAME}(?::[^}]*)?\}`];

/** How each language reads a setting. Text patterns are enough, because only the name matters. */
const LANGUAGES: [RegExp, string[]][] = [
  [/\.([cm]?[jt]sx?|vue|svelte|astro)$/, [...JS, HELPER]],
  [/\.prisma$/, [HELPER]],
  [/\.py$/, [String.raw`\benviron(?:\.(?:get|pop|setdefault))?${QUOTED}`, String.raw`\benviron\[\s*["']${NAME}["']\s*\]`, String.raw`\bgetenv${QUOTED}`, HELPER, String.raw`(?<![\w.])config${QUOTED}`]],
  [/\.go$/, [String.raw`\bos\.(?:Getenv|LookupEnv)${QUOTED}`, String.raw`\b(?:env|envconfig):"${NAME}[",]`]],
  [/\.(rb|erb|ru)$|(^|\/)Rakefile$/, [String.raw`\bENV\[\s*["']${NAME}["']\s*\]`, String.raw`\bENV\.fetch${QUOTED}`]],
  [/\.php$/, [String.raw`\bgetenv${QUOTED}`, String.raw`\$_(?:ENV|SERVER)\[\s*["']${NAME}["']\s*\]`, HELPER]],
  [/\.(java|kts?|scala|groovy)$/, [...JVM, ...HOLES]],
  [/(^|\/)application[\w-]*\.(ya?ml|properties)$/, HOLES],
  [/\.rs$/, [String.raw`\b(?:env|dotenvy)::var(?:_os)?${QUOTED}`]],
  [/\.(cs|fs|vb)$/, [String.raw`\bGetEnvironmentVariable${QUOTED}`, String.raw`\b_?[cC]onfiguration\[\s*"${NAME}"\s*\]`]],
  [/\.exs?$/, [String.raw`\bSystem\.(?:get_env|fetch_env!?)${QUOTED}`]],
];

/** Part of every Vite project. */
const BUILT_IN = /\bimport\.meta\.env\W*(MODE|DEV|PROD|SSR|BASE_URL)\b/;

/** Code that does not run when the app starts, or that somebody else wrote. */
const SKIPPED = [
  "**/{node_modules,vendor,vendored,third_party,third-party,.yarn,.venv,venv,site-packages,.next,dist,build,out,coverage,target}/**",
  "**/{__tests__,__mocks__,__fixtures__,tests,test,spec,e2e,cypress,playwright,testdata,fixtures}/**",
  "**/*.{test,spec,e2e,stories}.*", "**/{test_*,conftest}.py", "**/*_test.{go,py,rb}", "**/*_spec.rb", "**/*.min.js", "**/*.d.{ts,mts,cts}",
];

const skipped = picomatch(SKIPPED, { dot: true });
/** Whether nothing in a folder is wanted. */
export const isSkipped = (folder: string): boolean => skipped(`${folder}/x`);
const isExample = (file: string): boolean => EXAMPLES.test(file);
export const isWanted = (file: string): boolean => !skipped(file) && (isExample(file) || path.posix.basename(file).startsWith("application") || LANGUAGES.some(([matches]) => matches.test(file)));

const compiled = LANGUAGES.map(([matches, patterns]) => [matches, new RegExp(patterns.join("|"), "g")] as const);
/** `const { API_KEY, PORT: port = 3000 } = process.env` */
const UNPACKED = /\{([^{}]*)\}\s*=\s*(?:process|Bun|import\.meta)\.env\b(?!\s*[.[?])/g;

/** Collects names of settings from files. */
export class Names {
  /** Where each setting is used, or else where the example file lists it. */
  readonly places = new Map<string, Place>();
  private readonly listed = new Map<string, Place>();

  readonly read = (file: string, text: string): void => {
    const lineAt = (index: number): number => text.slice(0, index).split("\n").length;
    const add = (to: Map<string, Place>, name: string, index: number): void => {
      if (!SYSTEM.test(name) && !to.has(name)) to.set(name, { file, line: lineAt(index) });
    };
    if (isExample(file)) {
      for (const match of text.matchAll(/^[ \t]*(?:export[ \t]+)?([A-Za-z_]\w*)[ \t]*=/gm)) add(this.listed, match[1]!, match.index);
      return;
    }
    for (const [matches, pattern] of compiled) {
      if (!matches.test(file)) continue;
      for (const match of text.matchAll(pattern)) {
        const name = match.slice(1).find(Boolean);
        if (name && !BUILT_IN.test(match[0])) add(this.places, name, match.index);
      }
    }
    if (!compiled[0]![0].test(file)) return;
    for (const match of text.matchAll(UNPACKED)) {
      for (const [, name] of match[1]!.matchAll(/(?:^|,)\s*([A-Z][A-Z0-9_]+)(?=\s*(?:[:=,]|$))/g)) add(this.places, name!, match.index);
    }
  };

  /** Those that are not set by the system. */
  others(names: string[]): string[] {
    return names.filter((name) => !SYSTEM.test(name));
  }

  /** Every setting, with the best place to show. */
  all(): Map<string, Place> {
    return new Map([...this.listed, ...this.places]);
  }
}
