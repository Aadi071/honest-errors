// Starts a stand-in for the database, and then checks the sample app.
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";

const database = createServer((socket) => socket.on("error", () => {}).end()).listen(4601, "127.0.0.1", () => {
  const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
  const args = [cli, "--dir", fileURLToPath(new URL(".", import.meta.url)), ...process.argv.slice(2)];
  spawn(process.execPath, args, { stdio: "inherit" }).on("exit", (code) => {
    database.close();
    process.exitCode = code ?? 2;
  });
});
