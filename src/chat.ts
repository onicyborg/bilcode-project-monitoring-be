import { Database } from "./database";
import { isRecord, UpstreamError } from "./upstream";

const str = (x: unknown) => (typeof x === "string" ? x : "");
const id = (x: unknown) =>
  typeof x === "number" && Number.isSafeInteger(x) && x > 0 ? x : null;
const person = (x: unknown) =>
  isRecord(x) ? { id: id(x.id), name: str(x.name) } : null;
function item(x: unknown) {
  if (!isRecord(x) || !id(x.id))
    throw new UpstreamError("Format chat Bilcode berubah.");
  return x;
}
export function threadList(data: Record<string, unknown>) {
  if (!Array.isArray(data.threads))
    throw new UpstreamError("Daftar chat tidak valid.");
  return data.threads.map((value) => {
    const t = item(value),
      client = person(t.client),
      project = isRecord(t.project) ? t.project : null;
    return {
      id: Number(t.id),
      name: t.is_group
        ? str(t.title) || "Grup"
        : project
          ? client?.name || "Klien"
          : "Admin Bilcode",
      project: str(project?.title),
      projectId: id(project?.id),
      deadline: str(project?.deadline),
      progress: typeof project?.progress === "number" ? project.progress : 0,
      docs: Array.isArray(project?.reference_files)
        ? project.reference_files.map(attachment).filter((a) => a.url)
        : [],
      milestones: Array.isArray(project?.milestones)
        ? project.milestones
            .filter(isRecord)
            .map((m) => str(m.title))
            .filter(Boolean)
        : [],
      names: [person(t.client)?.name, person(t.worker)?.name, "admin"].filter(
        Boolean,
      ),

      workerName: person(t.worker)?.name || "Worker",
      clientReadAt: isRecord(t.read_receipts)
        ? str(t.read_receipts.client)
        : "",
      muted: Boolean(t.muted ?? t.is_muted),
      archived: Boolean(t.archived),
      clientId: client?.id,
      workerId: person(t.worker)?.id,
      unread: Boolean(t.unread),
      preview: str(t.last_message_preview),
      updated: str(t.last_message_at),
    };
  });
}
export function attachment(value: unknown) {
  const a = isRecord(value) ? value : { url: value };
  const raw = str(a.url) || str(a.path);
  let url = "",
    filename = "";
  try {
    if (raw && !raw.startsWith("//")) {
      const u = new URL(raw, "https://cdn.bilcode.id/");
      if (u.protocol === "https:" && !u.username && !u.password) {
        url = u.href;
        filename = decodeURIComponent(u.pathname.split("/").pop() || "");
      }
    }
  } catch {}
  const name = str(a.name) || filename || "Lampiran";
  const extension = (name || filename).split(".").pop()?.toLowerCase() || "";
  const kind = ["png", "jpeg", "jpg", "webp", "gif", "avif"].includes(extension)
    ? "image"
    : ["mp4", "webm", "mov"].includes(extension)
      ? "video"
      : "file";
  return { name, url, kind };
}
export function message(value: unknown, thread: number) {
  const m = item(value);
  if (m.thread_id != null && m.thread_id !== thread)
    throw new UpstreamError("Percakapan tidak sesuai.");
  const files =
    !m.deleted_at && Array.isArray(m.attachments)
      ? m.attachments.map(attachment)
      : [];
  return {
    id: Number(m.id),
    senderId: id(m.sender_id),
    name: person(m.sender)?.name || "Pengirim",
    role: isRecord(m.sender) ? str(m.sender.role) : "",
    body: m.deleted_at ? "" : str(m.body),
    deleted: Boolean(m.deleted_at),
    time: str(m.created_at),
    pinned: Boolean(m.pinned_at),
    edited: Boolean(m.edited_at),
    reply: isRecord(m.reply_to)
      ? {
          name: person(m.reply_to.sender)?.name || "Pengirim",
          body: m.reply_to.deleted_at
            ? "Pesan dihapus"
            : str(m.reply_to.body) || "Lampiran",
        }
      : null,
    reactions: Array.isArray(m.reactions)
      ? m.reactions
          .filter(isRecord)
          .map((r) => str(r.emoji))
          .filter(Boolean)
      : [],
    files,
    attachments: files.map((a) => a.name),
  };
}
export function historyPath(id: number, page?: number) {
  return `/${id}/messages` + (page === undefined ? "" : `?page=${page}`);
}
export function messagePage(
  data: Record<string, unknown>,
  thread: number,
  page?: number,
) {
  const p = data.messages;
  if (
    !isRecord(p) ||
    !Array.isArray(p.data) ||
    !id(p.current_page) ||
    (page !== undefined && p.current_page !== page)
  )
    throw new UpstreamError("Halaman pesan tidak valid.");
  return {
    items: p.data.map((m) => message(m, thread)),
    currentPage: Number(p.current_page),
  };
}

type Thread = ReturnType<typeof threadList>[number];
type Message = ReturnType<typeof message>;

// The monitor lease serializes scans. Advance only after GOWA acknowledges each incoming message.
export async function notifyChat(
  db: Database,
  threads: Thread[],
  history: (
    id: number,
    page?: number,
  ) => Promise<ReturnType<typeof messagePage>>,
  deliver: (text: string) => Promise<void>,
  signal: AbortSignal,
) {
  const { startedAt } = await db.chatCursor.findUniqueOrThrow({
    where: { threadId: 0 },
  });
  let failed = false;
  for (const t of threads) {
    signal.throwIfAborted();
    const stamp = Date.parse(t.updated);
    if (stamp < startedAt.getTime()) continue;
    try {
      const cursor = await db.chatCursor.upsert({
        where: { threadId: t.id },
        create: { threadId: t.id },
        update: {},
      });
      if (cursor.observedAt?.getTime() === stamp && stamp < Date.now() - 60000)
        continue;
      const pending = new Map<number, Message>();
      let page: number | undefined;
      while (true) {
        signal.throwIfAborted();
        const result = await history(t.id, page);
        let boundary = false;
        for (const m of result.items) {
          const time = Date.parse(m.time);
          if (!Number.isFinite(time))
            throw new Error("Tanggal pesan tidak valid");
          if (m.id <= cursor.lastId || time < startedAt.getTime())
            boundary = true;
          else pending.set(m.id, m);
        }
        if (boundary || result.currentPage <= 1) break;
        page = result.currentPage - 1;
      }
      for (const m of [...pending.values()].sort((a, b) => a.id - b.id)) {
        if (
          !m.deleted &&
          m.senderId !== t.workerId &&
          ((m.senderId !== null && m.senderId === t.clientId) ||
            m.role === "client")
        ) {
          const origin = (
            process.env.APP_ORIGIN || "http://localhost:3100"
          ).split(",")[0];
          await deliver(
            [
              "Pesan baru dari " + m.name,
              t.project,
              (m.body || "Lampiran").slice(0, 800),
              origin + "/chat?thread=" + t.id,
            ]
              .filter(Boolean)
              .join("\n"),
          );
        }
        await db.chatCursor.update({
          where: { threadId: t.id },
          data: { lastId: m.id },
        });
      }
      await db.chatCursor.update({
        where: { threadId: t.id },
        data: { observedAt: Number.isFinite(stamp) ? new Date(stamp) : null },
      });
    } catch (error) {
      signal.throwIfAborted();
      failed = true;
    }
  }
  if (failed) throw new Error("Sinkronisasi pesan belum selesai.");
}
