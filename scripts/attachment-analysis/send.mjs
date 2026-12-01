import { readFile, writeFile } from "node:fs/promises";
const [requestPath, outputPath] = process.argv.slice(2);
if (!process.env.VIKEY_API_KEY) throw new Error("VIKEY_API_KEY must be set");
const body = await readFile(requestPath, "utf8");
const start = Date.now();
const response = await fetch("https://api.vikey.ai/v1/chat/completions", {
  method: "POST",
  headers: {
    Authorization: `Bearer ${process.env.VIKEY_API_KEY}`,
    "Content-Type": "application/json",
  },
  body,
  signal: AbortSignal.timeout(120000),
});
await writeFile(
  outputPath,
  JSON.stringify({
    status: response.status,
    durationMs: Date.now() - start,
    body: await response.text(),
  }),
);
console.log(`AI request completed: HTTP ${response.status}`);
