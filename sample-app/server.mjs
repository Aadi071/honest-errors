// A small shop with one mistake of each kind in how it reads its settings.
import { createServer } from "node:http";
import { connect } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";

const { DB_HOST, DB_PORT, API_KEY, SMTP_HOST, QUEUE_URL, PORT } = process.env;

// Clear: the error names the setting.
if (!API_KEY) {
  console.error("Missing environment variable: API_KEY");
  process.exit(1);
}

// Stuck: it waits for a value that never comes, and says nothing.
while (!QUEUE_URL) await sleep(100);

// Silent: nobody hears about it until the first mail.
const sendMail = () => connect({ host: SMTP_HOST, port: 25 });

// Vague: without DB_PORT, Node says "Port should be >= 0 and < 65536".
// Partly: with a wrong one, it shows the address, but not where that comes from.
await new Promise((resolve, reject) => {
  const database = connect({ host: DB_HOST, port: Number(DB_PORT) });
  database.on("connect", () => resolve(database.end())).on("error", reject);
});

createServer((request, response) => {
  if (request.url === "/order") sendMail();
  response.end("ok");
}).listen(Number(PORT), () => console.log(`Shop is ready on port ${PORT}`));
