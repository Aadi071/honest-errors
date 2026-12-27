// Windows only. This program waits until it is inside a job, and then starts the app.
// Everything that the app starts is then in the job too, and can be stopped together.
import { spawn } from "node:child_process";

process.once("message", ({ command, env }: { command: string; env: NodeJS.ProcessEnv }) => {
  const app = spawn(command, { shell: true, stdio: "inherit", env, windowsHide: true });
  app.on("exit", (code) => {
    process.exitCode = code ?? 1;
    process.disconnect();
  });
});
