import { isRecord } from "./upstream";

const driveApi = "https://www.googleapis.com/drive/v3/files";
const folderMime = "application/vnd.google-apps.folder";
const documentMime = "application/vnd.google-apps.document";
const spreadsheetMime = "application/vnd.google-apps.spreadsheet";
const validId = /^[\w-]{1,200}$/;
const maximumBytes = 10 * 1024 * 1024;
const maximumFolders = 20;
const maximumPages = 30;
export const maximumDriveFiles = 12;

type DriveItem = { id: string; resourceKey?: string };
export type DriveFile = DriveItem & { name: string; mimeType: string };
type Folder = DriveItem & { path: string };

export function driveFolder(url: string): DriveItem | undefined {
  const parsed = URL.parse(url);
  if (
    !parsed ||
    parsed.origin !== "https://drive.google.com" ||
    parsed.username ||
    parsed.password
  )
    return;
  const id = /^\/drive\/(?:u\/\d+\/)?folders\/([\w-]+)\/?$/.exec(
    parsed.pathname,
  )?.[1];
  if (!id || !validId.test(id)) return;
  const key = parsed.searchParams.get("resourcekey");
  return { id, resourceKey: key && validId.test(key) ? key : undefined };
}

async function driveRequest(
  path: string,
  query: Record<string, string>,
  item: DriveItem,
  signal: AbortSignal,
) {
  const key = process.env.GOOGLE_DRIVE_API_KEY?.trim();
  if (!key) throw Error("Google Drive API key missing");
  const url = new URL(driveApi + path);
  url.search = new URLSearchParams(query).toString();
  const headers: Record<string, string> = { "x-goog-api-key": key };
  if (item.resourceKey)
    headers["X-Goog-Drive-Resource-Keys"] = item.id + "/" + item.resourceKey;
  const response = await fetch(url, {
    headers,
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw Error("Google Drive request failed");
  }
  return response;
}

export async function listDriveFolder(
  root: DriveItem,
  remaining: number,
  signal: AbortSignal,
) {
  const files: DriveFile[] = [];
  const notes: string[] = [];
  const queue: Folder[] = [{ ...root, path: "" }];
  const seen = new Set([root.id]);
  let pages = 0;
  let limited = false;
  for (const folder of queue) {
    let pageToken = "";
    do {
      if (pages++ >= maximumPages || files.length >= remaining)
        return { files, notes, limited: true };
      try {
        const response = await driveRequest(
          "",
          {
            q: "'" + folder.id + "' in parents and trashed = false",
            fields:
              "nextPageToken,incompleteSearch,files(id,name,mimeType,resourceKey)",
            pageSize: "100",
            orderBy: "name",
            supportsAllDrives: "true",
            includeItemsFromAllDrives: "true",
            ...(pageToken ? { pageToken } : {}),
          },
          folder,
          signal,
        );
        const result: unknown = await response.json();
        if (!isRecord(result) || !Array.isArray(result.files))
          throw Error("Invalid Drive listing");
        if (result.incompleteSearch === true) limited = true;
        for (const item of result.files) {
          if (
            !isRecord(item) ||
            typeof item.id !== "string" ||
            !validId.test(item.id) ||
            typeof item.name !== "string" ||
            typeof item.mimeType !== "string" ||
            seen.has(item.id)
          )
            continue;
          const id = item.id;
          const resourceKey =
            typeof item.resourceKey === "string" &&
            validId.test(item.resourceKey)
              ? item.resourceKey
              : undefined;
          const name =
            folder.path + item.name.replace(/[\r\n]/g, " ").slice(0, 100);
          seen.add(id);
          if (item.mimeType === folderMime) {
            if (queue.length >= maximumFolders) limited = true;
            else queue.push({ id, resourceKey, path: name + "/" });
          } else if (files.length >= remaining) {
            limited = true;
          } else {
            files.push({
              id,
              resourceKey,
              name: name.slice(0, 240),
              mimeType: item.mimeType,
            });
          }
        }
        pageToken =
          typeof result.nextPageToken === "string" ? result.nextPageToken : "";
      } catch {
        signal.throwIfAborted();
        if (!folder.path)
          throw Error("Folder Google Drive tidak dapat diakses");
        notes.push(
          "Subfolder Google Drive tidak dapat diakses: " +
            folder.path.slice(0, 200),
        );
        break;
      }
    } while (pageToken);
  }
  return { files, notes, limited };
}

export async function readDriveFile(file: DriveFile, signal: AbortSignal) {
  const exportType =
    file.mimeType === documentMime
      ? "application/pdf"
      : file.mimeType === spreadsheetMime
        ? "application/pdf"
        : undefined;
  if (!exportType && file.mimeType.startsWith("application/vnd.google-apps."))
    throw Error("Unsupported Google Workspace file");
  const response = await driveRequest(
    "/" + file.id + (exportType ? "/export" : ""),
    exportType
      ? { mimeType: exportType }
      : { alt: "media", supportsAllDrives: "true" },
    file,
    signal,
  );
  const reader = response.body?.getReader();
  if (!reader) throw Error("Empty Drive download");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    if (Number(response.headers.get("content-length")) > maximumBytes)
      throw Error("Drive file too large");
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.length;
      if (size > maximumBytes) throw Error("Drive file too large");
      chunks.push(chunk.value);
    }
    if (!size) throw Error("Empty Drive download");
    return { bytes: Buffer.concat(chunks), kind: exportType || file.mimeType };
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
