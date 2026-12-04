import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import type { AttachmentContext } from "./attachments";
import { isRecord } from "./upstream";

export function hermesConfigured() {
  return Boolean(process.env.HERMES_BID_BASE_URL);
}
export function bidAIConfigured() {
  return process.env.NODE_ENV === "test" && !hermesConfigured()
    ? Boolean(process.env.VIKEY_API_KEY)
    : hermesConfigured();
}

export async function hermesJob(
  payload: Record<string, unknown>,
  context?: AttachmentContext,
) {
  if (!context) return undefined;
  const root = process.env.HERMES_BID_JOB_DIR || "/bid-inputs";
  await mkdir(root, { recursive: true, mode: 0o750 });
  const dir = await mkdtemp(join(root, "project-" + Number(payload.id) + "-"));
  try {
    await chmod(dir, 0o2750);
    const sources = await Promise.all(
      context.sources.map(async (source) => {
        const file = source.original
          ? source.id + source.original.extension
          : null;
        if (file && source.original)
          await writeFile(join(dir, file), source.original.bytes, {
            mode: 0o640,
          });
        if (source.text)
          await writeFile(
            join(dir, source.id + ".txt.extracted"),
            source.text,
            { mode: 0o640 },
          );
        for (const [index, image] of source.images.entries())
          await writeFile(
            join(dir, source.id + "-" + (index + 1) + ".jpg"),
            Buffer.from(image, "base64"),
            { mode: 0o640 },
          );
        return {
          id: source.id,
          name: source.name,
          file,
          url: source.url,
          textFile: source.text ? source.id + ".txt.extracted" : null,
          imageCount: source.images.length,
          notes: source.notes,
        };
      }),
    );
    const links = context.sources
      .filter((s) => s.link && s.url)
      .map((s) => s.url);
    if (links.length)
      await writeFile(join(dir, "references.txt"), links.join("\n") + "\n", {
        mode: 0o640,
      });
    await writeFile(
      join(dir, "project.json"),
      JSON.stringify(payload, null, 2),
      { mode: 0o640 },
    );
    await writeFile(
      join(dir, "manifest.json"),
      JSON.stringify({ sources, notes: context.notes }, null, 2),
      { mode: 0o640 },
    );
    return dir;
  } catch (error) {
    await removeHermesJob(dir);
    throw error;
  }
}

export async function removeHermesJob(dir: string | undefined) {
  if (dir)
    await rm(dir, { recursive: true, force: true }).catch(() =>
      console.error("Failed to remove Hermes bid job"),
    );
}

export async function hermesKey() {
  const key = (
    await readFile(
      process.env.HERMES_BID_KEY_FILE || "/run/hermes-bid-auth/api-key",
      "utf8",
    )
  ).trim();
  if (!key) throw Error("Hermes API key missing");
  return key;
}

export function hermesEvidence(
  analysis: Record<string, unknown>,
  context: AttachmentContext,
) {
  const reviews = Array.isArray(analysis.sources_review)
    ? analysis.sources_review
    : [];
  return context.sources.flatMap((source) => {
    const matches = reviews.filter(
      (entry) => isRecord(entry) && entry.source_id === source.id,
    );
    const row = matches[0];
    return matches.length === 1 &&
      isRecord(row) &&
      row.status === "reviewed" &&
      typeof row.summary === "string" &&
      row.summary.trim().length >= 8
      ? []
      : [source.name + ": Hermes belum menyelesaikan pemeriksaan sumber ini."];
  });
}
