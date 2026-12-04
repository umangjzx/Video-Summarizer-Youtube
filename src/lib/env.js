import { config as loadEnv } from "dotenv";
import fs from "fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

// Resolve relative to the project root (not the current directory) so it works no matter
// where the process is launched from. Supports both `.env` and the older `main.env`.
const rootDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const envPath = [join(rootDir, ".env"), join(rootDir, "main.env")].find((p) => fs.existsSync(p));
if (envPath) loadEnv({ path: envPath, quiet: true });

export function requireApiKey() {
  const key = process.env.YOUTUBE_API_KEY;
  if (!key) {
    console.error(
      "FATAL: YOUTUBE_API_KEY is not set. Put it in a .env file (YOUTUBE_API_KEY=...) or export it in your shell."
    );
    process.exit(1);
  }
  return key;
}
