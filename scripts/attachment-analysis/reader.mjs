import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const exec = promisify(execFile);
export const maxBytes = 8 * 1024 * 1024;
export function attachmentUrl(value) {
  const u = new URL(value);
  if (
    u.origin !== "https://cdn.bilcode.id" ||
    u.username ||
    u.password ||
    !u.pathname.startsWith("/project-references/") ||
    u.search ||
    u.hash
  )
    throw new Error("Attachment origin/path is not allowed");
  return u;
}
export async function download(value, signal, fetcher = fetch) {
  const u = attachmentUrl(value);
  const r = await fetcher(u, {
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
  });
  if (!r.ok || !r.body) throw new Error("Attachment download failed");
  if (Number(r.headers.get("content-length")) > maxBytes)
    throw new Error("Attachment exceeds size limit");
  const reader = r.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxBytes) throw new Error("Attachment exceeds size limit");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
}
export async function extract(bytes, extension) {
  if (bytes.length > maxBytes) throw new Error("Attachment exceeds size limit");
  if ([".jpeg", ".jpg", ".png"].includes(extension)) {
    const png = bytes
      .subarray(0, 8)
      .equals(Buffer.from("89504e470d0a1a0a", "hex"));
    const jpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
    if (!png && !jpeg) throw new Error("Invalid image signature");
    return { mode: "IMAGE", mime: png ? "image/png" : "image/jpeg", bytes };
  }
  const dir = await mkdtemp(join(tmpdir(), "bilcode-attachment-"));
  try {
    const path = join(dir, "input" + extension);
    await writeFile(path, bytes);
    let result;
    if (extension === ".docx") {
      if (bytes[0] !== 80 || bytes[1] !== 75)
        throw new Error("Invalid DOCX signature");
      result = JSON.parse(
        (
          await exec(
            "python3",
            [fileURLToPath(new URL("./extract.py", import.meta.url)), path],
            { timeout: 15000, maxBuffer: 1024 * 1024 },
          )
        ).stdout,
      );
    } else if (extension === ".pdf") {
      if (bytes.subarray(0, 5).toString() !== "%PDF-")
        throw new Error("Invalid PDF signature");
      const { stdout } = await exec(
        "pdftotext",
        ["-layout", "-enc", "UTF-8", path, "-"],
        { timeout: 15000, maxBuffer: 1024 * 1024 },
      );
      result = { text: stdout, embeddedImages: null };
    } else throw new Error("Unsupported attachment format");
    if (!result.text?.trim())
      throw new Error("No readable text; OCR/manual review required");
    if (result.text.length > 100000)
      throw new Error("Document text exceeds limit; review required");
    return { mode: "TEXT", ...result };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
export const digest = (bytes) =>
  createHash("sha256").update(bytes).digest("hex");
