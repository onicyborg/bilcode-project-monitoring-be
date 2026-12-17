import { fetchReference } from "./reference-fetch";
import { Injectable } from "@nestjs/common";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, extname } from "node:path";
import { Database } from "./database";
import {
  driveFolder,
  listDriveFolder,
  maximumDriveFiles,
  readDriveFile,
  type DriveFile,
} from "./google-drive";
import { downloadPublicReference } from "./public-reference";
import { isRecord } from "./upstream";

const exec = promisify(execFile);
const hash = (s: string | Buffer) =>
  createHash("sha256").update(s).digest("hex");
export type AttachmentSource = {
  id: string;
  name: string;
  url: string;
  hash?: string;
  text: string;
  images: string[];
  notes: string[];
  original?: { bytes: Buffer; extension: string };
  link?: boolean;
  driveIssue?: string;
};
export type AttachmentContext = {
  digest: string;
  sources: AttachmentSource[];
  notes: string[];
};
export function attachmentTarget(value: string) {
  const u = new URL(value);
  if (
    u.origin !== "https://cdn.bilcode.id" ||
    u.username ||
    u.password ||
    u.search ||
    u.hash ||
    !u.pathname.startsWith("/project-references/")
  )
    throw Error("Attachment URL rejected");
  if (
    ![".pdf", ".docx", ".jpg", ".jpeg", ".png"].includes(
      extname(u.pathname).toLowerCase(),
    )
  )
    throw Error("Unsupported attachment");
  return u;
}
export async function readDownload(url: URL, signal: AbortSignal) {
  const response = await fetchReference(url, signal, 15000);
  const max = 8 * 1024 * 1024;
  if (
    !response.ok ||
    !response.body ||
    Number(response.headers.get("content-length")) > max
  )
    throw Error("Download failed");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const r = await reader.read();
      if (r.done) break;
      size += r.value.length;
      if (size > max) throw Error("Download size exceeded");
      chunks.push(r.value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
}
@Injectable()
export class Attachments {
  constructor(private readonly db: Database) {}
  async collect(
    payload: Record<string, unknown>,
    signal: AbortSignal,
    hermes = Boolean(process.env.HERMES_BID_BASE_URL),
    keepOriginal = false,
  ): Promise<AttachmentContext> {
    let refs = payload.reference_files;
    if (hermes && (refs == null || Array.isArray(refs))) {
      const known = Array.isArray(refs)
        ? refs.map((ref) => (typeof ref === "string" ? { url: ref } : ref))
        : [];
      const urls = new Set(known.filter(isRecord).map((ref) => ref.url));
      const links =
        String(payload.description || "")
          .slice(0, 20000)
          .match(/https?:\/\/[^\s<>"']+/g) || [];
      for (const link of links) {
        const url = link.replace(/[),.;\]]+$/, "");
        if (!urls.has(url)) {
          known.push({ url });
          urls.add(url);
        }
      }
      refs = known;
    }
    if (refs == null || (Array.isArray(refs) && !refs.length))
      return { digest: "", sources: [], notes: [] };
    if (!Array.isArray(refs) || (!hermes && refs.length > 6))
      return {
        digest: hash(JSON.stringify(refs)),
        sources: [],
        notes: [
          "Lampiran tidak valid atau melebihi enam file. Review manual diperlukan.",
        ],
      };
    const sources: AttachmentSource[] = [];
    const contextSignal = AbortSignal.any([signal, AbortSignal.timeout(90000)]);
    const expanded: { ref: unknown; driveFile?: DriveFile; issue?: string }[] =
      [];
    let remaining = maximumDriveFiles;
    const skipped = Math.max(0, refs.length - 6);
    for (const ref of refs.slice(0, 6)) {
      const url = isRecord(ref) && typeof ref.url === "string" ? ref.url : "";
      const folder = hermes ? driveFolder(url) : undefined;
      if (!folder) {
        expanded.push({ ref });
        continue;
      }
      const folderRef = { url, name: "Folder Google Drive" };
      try {
        const result = await listDriveFolder(folder, remaining, contextSignal);
        remaining -= result.files.length;
        for (const driveFile of result.files) {
          const fileUrl = new URL("https://drive.google.com/open");
          fileUrl.searchParams.set("id", driveFile.id);
          if (driveFile.resourceKey)
            fileUrl.searchParams.set("resourcekey", driveFile.resourceKey);
          expanded.push({
            ref: { name: driveFile.name, url: fileUrl.href },
            driveFile,
          });
        }
        const issues = [...result.notes];
        if (result.limited)
          issues.push(
            "Sebagian isi folder Google Drive belum diperiksa karena batas pemrosesan.",
          );
        else if (!result.files.length && !issues.length)
          issues.push(
            "Folder Google Drive kosong atau isinya belum dapat diakses.",
          );
        if (issues.length)
          expanded.push({
            ref: folderRef,
            issue: issues.join(" ").slice(0, 700),
          });
      } catch {
        signal.throwIfAborted();
        expanded.push({
          ref: folderRef,
          issue:
            "Folder Google Drive tidak dapat diakses. Mohon periksa izin berbagi atau kirim file referensi secara langsung.",
        });
      }
    }
    for (let i = 0; i < expanded.length; i += 2) {
      const batch = await Promise.all(
        expanded
          .slice(i, i + 2)
          .map(async (entry, index): Promise<AttachmentSource> => {
            const { ref, driveFile, issue } = entry;
            const item: AttachmentSource = {
              id: `file-${i + index + 1}`,
              name:
                isRecord(ref) && typeof ref.name === "string"
                  ? ref.name.slice(0, 240)
                  : "Lampiran",
              url: "",
              text: "",
              images: [],
              notes: [],
            };
            try {
              if (!isRecord(ref) || typeof ref.url !== "string")
                throw Error("Invalid reference");
              if (issue) {
                item.url = ref.url;
                item.link = true;
                item.driveIssue = issue;
                item.notes.push(issue);
                return item;
              }
              let extension: string;
              let bytes: Buffer;
              if (hermes) {
                const url = new URL(ref.url);
                if (
                  url.protocol !== "https:" ||
                  url.username ||
                  url.password ||
                  url.port
                )
                  throw Error("Invalid reference URL");
                item.url = url.href;
                item.link = true;
                if (
                  url.origin === "https://cdn.bilcode.id" &&
                  url.pathname.startsWith("/project-references/")
                ) {
                  extension = extname(url.pathname).toLowerCase();
                  bytes = await readDownload(url, contextSignal);
                  item.link = false;
                } else {
                  const result = driveFile
                    ? await readDriveFile(driveFile, contextSignal)
                    : await downloadPublicReference(url.href, contextSignal);
                  bytes = result.bytes;
                  extension =
                    (
                      {
                        "text/html": ".html",
                        "text/plain": ".txt",
                        "application/pdf": ".pdf",
                        "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
                          ".docx",
                        "image/jpeg": ".jpeg",
                        "image/png": ".png",
                        "image/webp": ".webp",
                        "image/gif": ".gif",
                      } as Record<string, string>
                    )[result.kind || ""] || extname(url.pathname).toLowerCase();
                }
                if (keepOriginal)
                  item.original = {
                    bytes,
                    extension: /^\.[a-z0-9]{1,8}$/.test(extension)
                      ? extension
                      : ".bin",
                  };
              } else {
                const url = attachmentTarget(ref.url);
                item.url = url.href;
                extension = extname(url.pathname).toLowerCase();
                bytes = await readDownload(url, contextSignal);
              }
              item.hash = hash(bytes);
              if (
                ![
                  ".pdf",
                  ".docx",
                  ".jpg",
                  ".jpeg",
                  ".png",
                  ".webp",
                  ".gif",
                  ".txt",
                  ".html",
                ].includes(extension)
              ) {
                const note = driveFile
                  ? "Format file Google Drive belum bisa diekstrak: " +
                    item.name +
                    "."
                  : "Format lampiran belum bisa diekstrak. Review berkas asli.";
                if (driveFile) item.driveIssue = note;
                item.notes.push(note);
                return item;
              }
              const key = hash(
                (hermes ? "extract-v2:" + extension + ":" : "extract-v1:") +
                  item.hash,
              );
              const cached = await this.db.attachmentCache.findUnique({
                where: { key },
              });
              let parsed: { text: string; images: string[]; notes: string[] };
              if (cached) parsed = cached.content as typeof parsed;
              else {
                const dir = await mkdtemp(join(tmpdir(), "bilcode-read-"));
                try {
                  const file = join(dir, "input" + extension);
                  await writeFile(file, bytes);
                  const { stdout } = await exec(
                    "python3",
                    [
                      join(process.cwd(), "scripts/attachments/read.py"),
                      file,
                      extension,
                    ],
                    {
                      timeout: 45000,
                      maxBuffer: 6 * 1024 * 1024,
                      signal: contextSignal,
                    },
                  );
                  parsed = JSON.parse(stdout);
                  await this.db.attachmentCache.upsert({
                    where: { key },
                    create: { key, content: parsed },
                    update: {},
                  });
                } finally {
                  await rm(dir, { recursive: true, force: true });
                }
              }
              Object.assign(item, parsed);
            } catch {
              if (signal.aborted) throw Error("Cancelled");
              const note = driveFile
                ? "File Google Drive belum dapat diakses atau dibaca: " +
                  item.name +
                  ". Mohon periksa izin atau kirim file langsung."
                : "Lampiran gagal dibaca lengkap. Periksa file asli sebelum mengirim bid.";
              if (driveFile) item.driveIssue = note;
              item.notes.push(note);
            }
            return item;
          }),
      );
      sources.push(...batch);
    }
    let imageCount = 0,
      textCount = 0;
    for (const s of sources) {
      textCount += s.text.length;
      if (textCount > 180000) {
        s.text = "";
        s.notes.push("Anggaran teks terlampaui; baca dokumen asli.");
      }
      const remaining = Math.max(0, 8 - imageCount);
      if (s.images.length > remaining)
        s.notes.push(
          "Sebagian gambar belum dianalisis karena batas delapan gambar.",
        );
      s.images = s.images.slice(0, remaining);
      imageCount += s.images.length;
    }
    await this.db.attachmentCache.deleteMany({
      where: { createdAt: { lt: new Date(Date.now() - 2 * 86400000) } },
    });
    return {
      digest: hash(
        JSON.stringify(sources.map((s) => [s.id, s.url, s.hash, s.notes])),
      ),
      sources,
      notes: [
        ...(skipped
          ? [
              `${skipped} referensi tambahan belum diperiksa karena batas enam referensi per proyek.`,
            ]
          : []),
        ...sources.flatMap((s) => s.notes.map((n) => `${s.name}: ${n}`)),
      ],
    };
  }
}
