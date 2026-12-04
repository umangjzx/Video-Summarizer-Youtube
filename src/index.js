import { requireApiKey } from "./lib/env.js";
import { createApp } from "./app.js";

const app = createApp({ apiKey: requireApiKey() });

// Never let a stray rejection/exception take the connector down.
process.on("unhandledRejection", (e) => console.error("unhandledRejection:", e));
process.on("uncaughtException", (e) => console.error("uncaughtException:", e));

const PORT = process.env.PORT || 8080;
const httpServer = app.listen(PORT, () => {
  console.error(`youtube-mcp-server listening on port ${PORT}, endpoint: /mcp`);
});
httpServer.on("error", (e) => {
  if (e.code === "EADDRINUSE") {
    console.error(`FATAL: port ${PORT} is already in use (is another copy of the server still running?).`);
  } else {
    console.error("FATAL: HTTP server error:", e);
  }
  process.exit(1);
});
