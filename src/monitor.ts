import { checkSize, uploadKind } from "./chat-upload";
import {
  BadRequestException,
  ConflictException,
  Injectable,
  OnModuleDestroy,
  OnModuleInit,
  ServiceUnavailableException,
} from "@nestjs/common";
import { Client } from "pg";
import {
  attachment,
  threadList,
  historyPath,
  messagePage,
  message,
  notifyChat,
} from "./chat";
import { Bids } from "./bids";
import { createHash } from "node:crypto";
import { Database } from "./database";
import { Secrets } from "./secrets";
import { Audit } from "./audit";
import { ChatTextDto, UploadMetaDto, SettingsDto } from "./dto";
import { isRecord, Upstream, UpstreamError } from "./upstream";
import { CheckRun, Configuration, Prisma } from "./generated/prisma/client";
import { plainParts, projectSummary } from "./notification-summary";

const hourMs = 60 * 60 * 1000;
const checkCompletedMessage = (
  available: number,
  newProjects: number,
  sent: number,
) =>
  `Pengecekan selesai: ${available} tersedia, ${newProjects} baru, ${sent} dinotifikasikan.`;

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(",")}}`;
  return JSON.stringify(value);
}

export function projectKey(project: unknown) {
  if (project && typeof project === "object" && !Array.isArray(project)) {
    const value = project as Record<string, unknown>;
    for (const field of ["id", "uuid", "project_id"]) {
      if (typeof value[field] === "string" || typeof value[field] === "number")
        return `${field}:${value[field]}`;
    }
  }
  return `sha256:${createHash("sha256").update(canonical(project)).digest("hex")}`;
}

export function extractCookie(raw: string) {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new BadRequestException(
      "JSON cookie tidak valid. Gunakan hasil export cookie browser.",
    );
  }
  const list = Array.isArray(value)
    ? value
    : isRecord(value) && Array.isArray(value.cookies)
      ? value.cookies
      : [value];
  const cookie = list
    .filter(isRecord)
    .find(
      (item) =>
        item.name === "bilcode_refresh_token" &&
        ["bilcode.id", "api.bilcode.id"].includes(
          String(item.domain || "").replace(/^\./, ""),
        ),
    );
  if (
    !cookie ||
    typeof cookie.value !== "string" ||
    !/^[^\s;,\r\n]{16,4096}$/.test(cookie.value)
  ) {
    throw new BadRequestException(
      "Cookie bilcode_refresh_token untuk domain bilcode.id tidak ditemukan atau tidak valid.",
    );
  }
  if (
    typeof cookie.expirationDate === "number" &&
    cookie.expirationDate * 1000 < Date.now()
  ) {
    throw new BadRequestException(
      "Cookie sudah kedaluwarsa. Ekspor cookie dari sesi login yang baru.",
    );
  }
  return cookie.value as string;
}

@Injectable()
export class Monitor implements OnModuleInit, OnModuleDestroy {
  private gate: Promise<void> = Promise.resolve();
  private timer?: NodeJS.Timeout;
  private controller?: AbortController;
  private inFlight?: Promise<void>;
  private scanSignal?: AbortSignal;
  private pauseRequested = true;
  private busy = false;
  private accessToken?: string;
  private lease?: Client;
  private leaseHealthy = false;
  private logPurgeTimer?: NodeJS.Timeout;
  private logPurge?: Promise<void>;
  private pendingOtp?: { email: string; expiresAt: number; attempts: number };
  private otpRequestedAt = 0;

  constructor(
    private readonly db: Database,
    private readonly secrets: Secrets,
    private readonly upstream: Upstream,
    private readonly audit: Audit,
    private readonly bids: Bids,
  ) {}

  async onModuleInit() {
    // Session advisory locks require a direct connection, outside Neon's transaction pooler.
    this.lease = new Client({
      connectionString:
        process.env.DIRECT_DATABASE_URL || process.env.DATABASE_URL,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10000,
      connectionTimeoutMillis: 15000,
    });
    await this.lease.connect();
    const lock = await this.lease.query(
      "SELECT pg_try_advisory_lock(19860204, 741) AS acquired",
    );
    if (!lock.rows[0]?.acquired)
      throw new Error(
        "Another monitoring backend is already using this database",
      );
    this.leaseHealthy = true;
    await this.bids.recover();
    this.lease.on("error", (error) => this.leaseLost(error));
    await this.db.configuration.upsert({
      where: { id: "main" },
      update: {},
      create: {
        id: "main",
        gowaPasswordEncrypted: process.env.INITIAL_GOWA_PASSWORD
          ? this.secrets.encrypt(process.env.INITIAL_GOWA_PASSWORD)
          : null,
      },
    });
    await this.db.bilcodeSession.upsert({
      where: { id: "main" },
      update: {},
      create: { id: "main" },
    });
    const state = await this.db.monitorState.upsert({
      where: { id: "main" },
      update: {},
      create: { id: "main" },
    });
    await this.db.checkRun.updateMany({
      where: { status: "RUNNING" },
      data: {
        status: "CANCELLED",
        completedAt: new Date(),
        error: "Backend sebelumnya berhenti sebelum pengecekan selesai.",
      },
    });
    await this.db.eventLog.deleteMany({
      where: { createdAt: { lt: new Date(Date.now() - 14 * 86400000) } },
    });
    await this.audit.record(
      "BACKEND_STARTED",
      "Backend siap. Status monitoring dipulihkan dari database.",
    );
    this.pauseRequested = !state.desiredRunning;
    if (state.desiredRunning) this.schedule(0);
    this.purgeEmptyChecks();
    this.logPurgeTimer = setInterval(() => this.purgeEmptyChecks(), hourMs);
    this.logPurgeTimer.unref();
  }
  async onModuleDestroy() {
    this.pauseRequested = true;
    clearTimeout(this.timer);
    clearInterval(this.logPurgeTimer);
    this.controller?.abort();
    await this.inFlight?.catch(() => undefined);
    await this.logPurge;
    await this.lease?.end();
  }
  private purgeEmptyChecks() {
    if (!this.leaseHealthy || this.logPurge) return;
    const before = new Date(Date.now() - 24 * hourMs);
    this.logPurge = this.db
      .$transaction([
        this.db.checkRun.deleteMany({
          where: {
            startedAt: { lt: before },
            completedAt: { lt: before },
            status: "SUCCESS",
            available: 0,
            newProjects: 0,
            sent: 0,
            error: null,
          },
        }),
        this.db.eventLog.deleteMany({
          where: {
            createdAt: { lt: before },
            category: "ACTIVITY",
            action: "CHECK_COMPLETED",
            level: "SUCCESS",
            message: checkCompletedMessage(0, 0, 0),
          },
        }),
      ])
      .then(() => undefined)
      .catch(() => {
        console.error("Failed to purge expired empty Bilcode check logs.");
      })
      .finally(() => {
        this.logPurge = undefined;
      });
  }
  isLeaseHealthy() {
    return this.leaseHealthy;
  }
  private leaseLost(error: unknown) {
    if (!this.leaseHealthy) return;
    this.leaseHealthy = false;
    this.pauseRequested = true;
    clearTimeout(this.timer);
    clearInterval(this.logPurgeTimer);
    this.timer = undefined;
    this.controller?.abort();
    const code =
      error &&
      typeof error === "object" &&
      "code" in error &&
      [
        "ECONNRESET",
        "ETIMEDOUT",
        "EPIPE",
        "EAI_AGAIN",
        "ENOTFOUND",
        "57P01",
        "57P02",
        "57P03",
      ].includes(String(error.code))
        ? String(error.code)
        : "CONNECTION_LOST";
    console.error(
      `Monitoring lease connection lost (${code}); restarting backend.`,
    );
    // A hung database operation may prevent Nest shutdown hooks from completing.
    setTimeout(() => process.exit(1), 10000).unref();
    process.kill(process.pid, "SIGTERM");
  }
  private async exclusive<T>(work: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const previous = this.gate;
    this.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await work();
    } finally {
      release();
    }
  }
  private async stoppedOnly() {
    const state = await this.db.monitorState.findUniqueOrThrow({
      where: { id: "main" },
    });
    if (state.desiredRunning || !this.pauseRequested)
      throw new ConflictException(
        "Hentikan monitoring sebelum mengubah sesi atau konfigurasi.",
      );
  }
  private assertLease() {
    if (!this.leaseHealthy)
      throw new ServiceUnavailableException(
        "Koneksi pengendali monitoring terputus. Restart backend sebelum melanjutkan.",
      );
  }
  async summary() {
    const [state, session, config, checks, notifications, latestChecks] =
      await Promise.all([
        this.db.monitorState.findUniqueOrThrow({ where: { id: "main" } }),
        this.db.bilcodeSession.findUniqueOrThrow({ where: { id: "main" } }),
        this.db.configuration.findUniqueOrThrow({ where: { id: "main" } }),
        this.db.checkRun.count({
          where: { startedAt: { gte: new Date(Date.now() - 86400000) } },
        }),
        this.db.notification.count({ where: { status: "SENT" } }),
        this.db.checkRun.findMany({ take: 6, orderBy: { startedAt: "desc" } }),
      ]);
    const { refreshTokenEncrypted, ...safeSession } = session;
    const { gowaPasswordEncrypted, ...safeConfig } = config;
    return {
      state: { ...state, busy: this.busy, leaseHealthy: this.leaseHealthy },
      session: { ...safeSession, hasCookie: Boolean(refreshTokenEncrypted) },
      config: {
        ...safeConfig,
        hasGowaPassword: Boolean(gowaPasswordEncrypted),
      },
      statistics: { checks24h: checks, notificationsSent: notifications },
      latestChecks,
    };
  }
  private async authorized<T>(
    request: (token: string) => Promise<T>,
    signal: AbortSignal,
  ): Promise<T> {
    if (!this.accessToken) await this.refresh(signal);
    try {
      return await request(this.accessToken!);
    } catch (error) {
      if (!(error instanceof UpstreamError) || !error.auth || signal.aborted)
        throw error;
      await this.refresh(signal);
      return request(this.accessToken!);
    }
  }
  private chatRequest(
    path: string,
    signal: AbortSignal,
    body?: Record<string, unknown> | FormData,
    method = body ? "POST" : "GET",
  ) {
    return this.authorized(
      (token) => this.upstream.chat(token, path, signal, body, method),
      signal,
    );
  }
  private async chatOperation<T>(
    path: string,
    parse: (data: Record<string, unknown>) => T,
    body?: Record<string, unknown> | FormData,
    method = body ? "POST" : "GET",
  ) {
    const run = async (signal: AbortSignal, cachedToken?: string) => {
      try {
        const data = cachedToken
          ? await this.upstream.chat(cachedToken, path, signal, body, method)
          : await this.chatRequest(path, signal, body, method);
        return parse(data);
      } catch (error) {
        if (cachedToken && error instanceof UpstreamError && error.auth)
          throw new ConflictException(
            "Token sesi perlu diperbarui. Coba lagi setelah pengecekan monitoring selesai.",
          );
        if (
          error instanceof UpstreamError &&
          error.status &&
          error.status < 500
        )
          throw new BadRequestException(
            `Bilcode menolak permintaan chat (HTTP ${error.status}).`,
          );
        throw new ServiceUnavailableException(
          body
            ? "Pengiriman belum terkonfirmasi. Periksa riwayat sebelum mengirim kembali."
            : "Percakapan belum dapat dimuat dari Bilcode.",
        );
      }
    };
    this.assertLease();
    // During a scheduled scan the monitor remains the sole refresh owner.
    if (this.scanSignal && !this.scanSignal.aborted && this.accessToken)
      return run(this.scanSignal, this.accessToken);
    if (this.busy || this.inFlight)
      throw new ConflictException("Sesi sedang digunakan. Coba sebentar lagi.");
    return this.exclusive(async () => {
      this.assertLease();
      const session = await this.db.bilcodeSession.findUniqueOrThrow({
        where: { id: "main" },
      });
      if (session.authStatus !== "VALID")
        throw new BadRequestException("Validasi sesi Bilcode terlebih dahulu.");
      this.controller = new AbortController();
      try {
        return await run(this.controller.signal);
      } finally {
        this.controller = undefined;
      }
    });
  }
  chatThreads() {
    return this.chatOperation("/messages/threads", threadList);
  }
  private async history(
    id: number,
    page: number | undefined,
    signal: AbortSignal,
  ) {
    return messagePage(
      await this.chatRequest(
        "/messages/threads" + historyPath(id, page),
        signal,
      ),
      id,
      page,
    );
  }
  chatHistory(id: number, page?: number) {
    return this.chatOperation(
      "/messages/threads" + historyPath(id, page),
      (data) => messagePage(data, id, page),
    );
  }
  private fileTicket(type: string, id: number, data: Record<string, unknown>) {
    return this.secrets.encrypt(
      JSON.stringify({ type, id, expires: Date.now() + 3600000, data }),
    );
  }
  private openTicket(
    type: string,
    id: number,
    ticket: string,
  ): Record<string, unknown> {
    try {
      const x = JSON.parse(this.secrets.decrypt(ticket));
      if (
        x.type === type &&
        x.id === id &&
        x.expires > Date.now() &&
        isRecord(x.data)
      )
        return x.data;
    } catch {}
    throw new BadRequestException(
      "Lampiran tidak valid atau sudah kedaluwarsa. Pilih ulang berkas.",
    );
  }
  sendChat(id: number, dto: ChatTextDto) {
    const body = dto.body?.trim();
    const attachments = dto.files?.map((f) => this.openTicket("file", id, f));
    if (!body && !attachments?.length)
      throw new BadRequestException("Isi pesan atau pilih lampiran.");
    return this.chatOperation(
      `/messages/threads/${id}/messages`,
      (data) => message(data.message, id),
      {
        ...(body ? { body } : {}),
        ...(attachments?.length ? { attachments } : {}),
        ...(dto.reply_to_id ? { reply_to_id: dto.reply_to_id } : {}),
      },
    );
  }
  presignChat(id: number, meta: UploadMetaDto) {
    checkSize(meta.mime_type, meta.size);
    const fields = { ...meta, thread_id: id };
    return this.chatOperation(
      "/messages/attachments/presign",
      (data) => {
        if (!data.direct || typeof data.upload_url !== "string" || !data.key)
          return { direct: false };
        const url = new URL(data.upload_url);
        if (url.protocol !== "https:" || url.username || url.password)
          throw new Error("URL upload invalid");
        return {
          direct: true,
          url: url.href,
          ticket: this.fileTicket("upload", id, { ...fields, key: data.key }),
        };
      },
      fields,
    );
  }
  completeChat(id: number, ticket: string) {
    const fields = this.openTicket("upload", id, ticket);
    return this.chatOperation(
      "/messages/attachments/complete",
      (data) => ({
        file: this.fileTicket("file", id, {
          name: data.name || fields.filename,
          path: data.path || fields.key,
        }),
      }),
      fields,
    );
  }
  uploadChat(
    id: number,
    file: {
      buffer: Buffer;
      originalname: string;
      mimetype: string;
      size: number;
    },
  ) {
    if (
      !file?.size ||
      !file.originalname ||
      /[\x00-\x1f/\\]/.test(file.originalname)
    )
      throw new BadRequestException("Berkas tidak valid.");
    return this.uploadBlob(
      id,
      new Blob([new Uint8Array(file.buffer)], { type: file.mimetype }),
      file.originalname,
    );
  }
  uploadBlob(id: number, blob: Blob, name: string) {
    checkSize(blob.type, blob.size);
    const type = uploadKind(blob.type);
    const form = new FormData();
    form.append("thread_id", String(id));
    form.append("file", blob, name);
    return this.chatOperation(
      "/messages/attachments/" + type,
      (data) => {
        if (typeof data.path !== "string" || !data.path)
          throw new Error("Missing attachment");
        return {
          file: this.fileTicket("file", id, {
            path: data.path,
            name: data.name || name,
          }),
        };
      },
      form,
    );
  }
  async chatProgress(thread: number, progress: number, note?: string) {
    const room = (await this.chatThreads()).find((t) => t.id === thread);
    if (!room?.projectId)
      throw new BadRequestException("Room ini tidak terhubung ke proyek.");
    return this.chatOperation(
      `/worker/projects/${room.projectId}/quick-progress`,
      () => ({ ok: true }),
      { progress, ...(note ? { note } : {}) },
      "PATCH",
    );
  }
  chatMedia(id: number) {
    return this.chatOperation(`/messages/threads/${id}/media`, (d) =>
      Array.isArray(d.media) ? d.media.map(attachment) : [],
    );
  }
  chatSearch(id: number, q: string) {
    return this.chatOperation(
      `/messages/threads/${id}/search?q=${encodeURIComponent(q)}`,
      (d) =>
        Array.isArray(d.messages) ? d.messages.map((m) => message(m, id)) : [],
    );
  }
  threadAction(id: number, action: "read" | "mute" | "archive") {
    return this.chatOperation(
      `/messages/threads/${id}/${action}`,
      () => ({ ok: true }),
      undefined,
      "POST",
    );
  }
  messageAction(
    id: number,
    method: string,
    suffix: string,
    body?: Record<string, unknown>,
  ) {
    return this.chatOperation(
      `/messages/${id}${suffix}`,
      () => ({ ok: true }),
      body,
      method,
    );
  }
  authorizeChatSocket(id: number, socket_id: string) {
    return this.chatOperation("/broadcasting/auth", (d) => ({ auth: d.auth }), {
      socket_id,
      channel_name: "private-thread." + id,
    });
  }
  async refreshBidDashboard() {
    return this.bidOperation(async (signal) => {
      await this.bids.rememberProjects(await this.fetchProjects(signal));
      await this.bids.sync(
        (request) => this.authorized(request, signal),
        signal,
      );
      const config = await this.db.configuration.findUniqueOrThrow({
        where: { id: "main" },
      });
      await this.bids.notify(config, signal);
      return { message: "Proyek dan status bid diperbarui." };
    });
  }
  async prepareBidDraft(projectId: number) {
    return this.bidOperation(async (signal) => {
      const project = await this.db.bidProject.findUnique({
        where: { projectId },
      });
      if (!project?.available || project.hasApplied)
        throw new ConflictException(
          "Proyek tidak tersedia atau sudah dilamar.",
        );
      const app = await this.db.bidApplication.findUnique({
        where: { projectId },
      });
      if (app && app.state !== "FAILED")
        throw new ConflictException("Pengajuan sudah berjalan atau tercatat.");
      return this.bids.prepare(projectId, signal, true, true);
    });
  }
  async saveBidDraft(
    projectId: number,
    version: string,
    revision: number,
    payloadJson: string,
  ) {
    if (this.busy || this.inFlight)
      throw new ConflictException(
        "Pengecekan sedang berjalan. Coba sebentar lagi.",
      );
    return this.exclusive(async () => {
      this.assertLease();
      return this.bids.saveDraft(projectId, version, revision, payloadJson);
    });
  }
  async submitBid(projectId: number, version: string, revision?: number) {
    return this.bidOperation(async (signal) => {
      const result = await this.bids.submit(
        projectId,
        version,
        (request) => this.authorized(request, signal),
        async () => {
          await this.bids.rememberProjects(await this.fetchProjects(signal));
        },
        signal,
        "MANUAL",
        revision,
      );
      const config = await this.db.configuration.findUniqueOrThrow({
        where: { id: "main" },
      });
      await this.bids.notify(config, signal);
      return result;
    });
  }
  private async bidOperation<T>(work: (signal: AbortSignal) => Promise<T>) {
    if (this.busy || this.inFlight)
      throw new ConflictException(
        "Pengecekan atau pengajuan lain sedang berjalan. Coba sebentar lagi.",
      );
    return this.exclusive(async () => {
      this.assertLease();
      const session = await this.db.bilcodeSession.findUniqueOrThrow({
        where: { id: "main" },
      });
      if (session.authStatus !== "VALID")
        throw new BadRequestException("Validasi sesi Bilcode terlebih dahulu.");
      this.busy = true;
      this.controller = new AbortController();
      try {
        return await work(this.controller.signal);
      } catch (error) {
        if (
          error instanceof BadRequestException ||
          error instanceof ConflictException
        )
          throw error;
        if (error instanceof UpstreamError && error.auth) {
          this.accessToken = undefined;
          await this.db.bilcodeSession.update({
            where: { id: "main" },
            data: {
              authStatus: "INVALID",
              lastError: "Sesi Bilcode ditolak saat memproses bid.",
            },
          });
        }
        await this.bids.syncFailure(error);
        throw new BadRequestException(
          "Operasi bid belum selesai. Periksa status pengajuan dan sesi sebelum mencoba kembali.",
        );
      } finally {
        this.busy = false;
        this.controller = undefined;
      }
    });
  }
  async importCookie(raw: string) {
    const token = extractCookie(raw);
    return this.exclusive(async () => {
      await this.stoppedOnly();
      this.pendingOtp = undefined;
      this.accessToken = undefined;
      await this.db.bilcodeSession.update({
        where: { id: "main" },
        data: {
          refreshTokenEncrypted: this.secrets.encrypt(token),
          authStatus: "UNVERIFIED",
          importedAt: new Date(),
          validatedAt: null,
          refreshedAt: null,
          lastError: null,
        },
      });
      await this.audit.record(
        "COOKIE_IMPORTED",
        "Cookie Bilcode diganti. Validasi diperlukan sebelum monitoring dimulai.",
      );
      return this.summary();
    });
  }
  async removeCookie() {
    return this.exclusive(async () => {
      await this.stoppedOnly();
      this.pendingOtp = undefined;
      this.accessToken = undefined;
      await this.db.bilcodeSession.update({
        where: { id: "main" },
        data: {
          refreshTokenEncrypted: null,
          authStatus: "MISSING",
          importedAt: null,
          validatedAt: null,
          refreshedAt: null,
          lastError: null,
        },
      });
      await this.audit.record(
        "COOKIE_REMOVED",
        "Credential Bilcode dihapus dari penyimpanan.",
      );
      return this.summary();
    });
  }
  async requestOtp(email: string) {
    return this.exclusive(async () => {
      await this.stoppedOnly();
      if (Date.now() - this.otpRequestedAt < 60000)
        throw new BadRequestException(
          "Tunggu 60 detik sebelum meminta OTP kembali.",
        );
      this.otpRequestedAt = Date.now();
      this.pendingOtp = undefined;
      try {
        await this.upstream.requestEmailOtp(email);
        this.pendingOtp = {
          email,
          expiresAt: Date.now() + 10 * 60000,
          attempts: 0,
        };
        await this.audit.record(
          "BILCODE_OTP_REQUESTED",
          "Kode login Bilcode diminta melalui email.",
        );
        return {
          message: "Periksa email untuk kode OTP Bilcode.",
          retryAfterSeconds: 60,
        };
      } catch (error) {
        await this.audit.record(
          "BILCODE_OTP_REQUEST_FAILED",
          "Permintaan OTP Bilcode gagal.",
          "ERROR",
        );
        throw new BadRequestException(
          error instanceof UpstreamError && error.auth
            ? "Bilcode menolak permintaan OTP. Periksa email akun dan coba kembali."
            : "OTP belum dapat dikirim. Tunggu 60 detik lalu coba kembali.",
        );
      }
    });
  }
  async verifyOtp(email: string, code: string) {
    return this.exclusive(async () => {
      await this.stoppedOnly();
      const pending = this.pendingOtp;
      if (
        !pending ||
        pending.email !== email ||
        pending.expiresAt <= Date.now() ||
        pending.attempts >= 5
      )
        throw new BadRequestException(
          "Permintaan OTP tidak berlaku. Minta kode baru dari panel ini.",
        );
      pending.attempts++;
      let token: string;
      try {
        token = await this.upstream.verifyEmailOtp(email, code);
      } catch {
        await this.audit.record(
          "BILCODE_OTP_VERIFY_FAILED",
          "Verifikasi kode login Bilcode gagal.",
          "WARNING",
        );
        throw new BadRequestException(
          "Verifikasi OTP gagal. Periksa kode terbaru atau minta kode baru setelah 60 detik.",
        );
      }
      this.pendingOtp = undefined;
      this.accessToken = undefined;
      await this.db.bilcodeSession.update({
        where: { id: "main" },
        data: {
          refreshTokenEncrypted: this.secrets.encrypt(token),
          authStatus: "UNVERIFIED",
          importedAt: new Date(),
          validatedAt: null,
          refreshedAt: null,
          lastError: null,
        },
      });
      await this.audit.record(
        "BILCODE_OTP_LOGIN",
        "Login OTP berhasil. Sesi tersimpan; validasi diperlukan sebelum monitoring dimulai.",
        "SUCCESS",
      );
      return {
        message:
          "Sesi Bilcode tersimpan. Jalankan validasi sesi sebelum Mulai.",
      };
    });
  }
  private async refresh(signal: AbortSignal) {
    const session = await this.db.bilcodeSession.findUniqueOrThrow({
      where: { id: "main" },
    });
    if (!session.refreshTokenEncrypted)
      throw new UpstreamError("Cookie Bilcode belum tersedia.", true);
    const result = await this.upstream.refresh(
      this.secrets.decrypt(session.refreshTokenEncrypted),
      signal,
    );
    // Persist rotation before any subsequent API request can fail.
    await this.db.bilcodeSession.update({
      where: { id: "main" },
      data: {
        refreshTokenEncrypted: this.secrets.encrypt(result.refreshToken),
        refreshedAt: new Date(),
      },
    });
    this.accessToken = result.accessToken;
    await this.audit.record(
      "TOKEN_REFRESHED",
      "Access token diperbarui dan refresh cookie tersimpan.",
    );
  }
  private async fetchProjects(signal: AbortSignal) {
    if (!this.accessToken) await this.refresh(signal);
    const projects: unknown[] = [];
    for (let page = 1; page <= 1000; page++) {
      let result;
      try {
        result = await this.upstream.projects(this.accessToken!, page, signal);
      } catch (error) {
        if (!(error instanceof UpstreamError) || !error.auth) throw error;
        await this.refresh(signal);
        result = await this.upstream.projects(this.accessToken!, page, signal);
      }
      projects.push(...result.items);
      if (page >= result.lastPage) {
        await this.db.bilcodeSession.update({
          where: { id: "main" },
          data: {
            authStatus: "VALID",
            validatedAt: new Date(),
            lastError: null,
          },
        });
        return projects;
      }
    }
    throw new UpstreamError("Batas pagination terlampaui.");
  }
  async validateSession() {
    return this.exclusive(async () => {
      await this.stoppedOnly();
      this.controller = new AbortController();
      try {
        // Force validation against the stored refresh cookie, not a cached access token.
        this.accessToken = undefined;
        const projects = await this.fetchProjects(this.controller.signal);
        await this.audit.record(
          "SESSION_VALIDATED",
          `Validasi sesi berhasil. ${projects.length} proyek tersedia.`,
          "SUCCESS",
        );
        return {
          message: "Sesi valid. Monitoring dapat dimulai.",
          available: projects.length,
          summary: await this.summary(),
        };
      } catch (error) {
        const message = this.controller.signal.aborted
          ? "Validasi dibatalkan."
          : this.safeError(error);
        if (error instanceof UpstreamError && error.auth) {
          await this.db.bilcodeSession.update({
            where: { id: "main" },
            data: { authStatus: "INVALID", lastError: message },
          });
        }
        await this.audit.record("SESSION_VALIDATION_FAILED", message, "ERROR");
        throw new BadRequestException(message);
      } finally {
        this.controller = undefined;
      }
    });
  }
  async start() {
    return this.exclusive(async () => {
      this.assertLease();
      const state = await this.db.monitorState.findUniqueOrThrow({
        where: { id: "main" },
      });
      if (state.desiredRunning && !this.pauseRequested) return this.summary();
      const session = await this.db.bilcodeSession.findUniqueOrThrow({
        where: { id: "main" },
      });
      const config = await this.db.configuration.findUniqueOrThrow({
        where: { id: "main" },
      });
      if (session.authStatus !== "VALID" || !session.refreshTokenEncrypted)
        throw new BadRequestException(
          "Unggah dan validasi cookie Bilcode terlebih dahulu.",
        );
      if (!config.gowaPasswordEncrypted)
        throw new BadRequestException(
          "Lengkapi konfigurasi GOWA terlebih dahulu.",
        );
      this.pauseRequested = false;
      await this.db.monitorState.update({
        where: { id: "main" },
        data: { desiredRunning: true, nextCheckAt: new Date() },
      });
      await this.audit.record(
        "MONITOR_STARTED",
        "Monitoring dimulai oleh operator.",
      );
      this.schedule(0);
      return this.summary();
    });
  }
  async stop() {
    this.pauseRequested = true;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.controller?.abort();
    return this.exclusive(async () => {
      // A queued start may have completed since stop was requested.
      this.pauseRequested = true;
      clearTimeout(this.timer);
      this.timer = undefined;
      this.controller?.abort();
      await this.db.monitorState.update({
        where: { id: "main" },
        data: { desiredRunning: false, nextCheckAt: null },
      });
      await this.audit.record(
        "MONITOR_STOPPED",
        "Monitoring dihentikan. Tidak ada request Bilcode berjalan.",
      );
      return this.summary();
    });
  }
  async checkOnce() {
    if (this.inFlight || this.busy)
      throw new ConflictException("Pengecekan lain sedang berjalan.");
    return this.exclusive(async () => {
      await this.stoppedOnly();
      this.assertLease();
      const session = await this.db.bilcodeSession.findUniqueOrThrow({
        where: { id: "main" },
      });
      if (session.authStatus !== "VALID")
        throw new BadRequestException("Validasi sesi terlebih dahulu.");
      await this.cycle(true);
      return this.summary();
    });
  }
  private schedule(milliseconds: number) {
    clearTimeout(this.timer);
    const timer = setTimeout(() => {
      this.inFlight = this.exclusive(() => this.cycle(false))
        .catch(() => {
          console.error("Monitoring cycle failed; inspect application logs.");
        })
        .finally(async () => {
          this.inFlight = undefined;
          await this.exclusive(async () => {
            const current = () =>
              !this.pauseRequested && this.leaseHealthy && this.timer === timer;
            if (current()) {
              try {
                const config = await this.db.configuration.findUniqueOrThrow({
                  where: { id: "main" },
                });
                if (!current()) return;
                const delay = config.intervalSeconds * 1000;
                await this.db.monitorState.update({
                  where: { id: "main" },
                  data: { nextCheckAt: new Date(Date.now() + delay) },
                });
                if (current()) this.schedule(delay);
              } catch {
                console.error("Failed to schedule next monitoring check.");
              }
            }
          });
        });
    }, milliseconds);
    this.timer = timer;
    timer.unref();
  }
  private safeError(error: unknown) {
    return error instanceof UpstreamError
      ? error.message
      : "Terjadi kesalahan internal saat memproses pengecekan.";
  }
  private async authNotification(
    config: Configuration,
    recovered: boolean,
    signal: AbortSignal,
  ) {
    if (!config.authAlerts) return;
    const state = await this.db.monitorState.findUniqueOrThrow({
      where: { id: "main" },
    });
    if (recovered !== state.authAlerted) return;
    const status = recovered
      ? "authentication_recovered"
      : "authentication_failed";
    const message = recovered
      ? "Autentikasi Bilcode pulih. Pengecekan dapat dilanjutkan."
      : "Autentikasi Bilcode gagal. Hentikan monitoring dan perbarui cookie melalui panel.";
    try {
      await this.upstream.send(config, message, signal);
      await this.db.monitorState.update({
        where: { id: "main" },
        data: { authAlerted: !recovered },
      });
      await this.audit.record(
        status.toUpperCase(),
        message,
        recovered ? "SUCCESS" : "WARNING",
        "NOTIFICATION",
      );
    } catch {
      if (!signal.aborted)
        await this.audit.record(
          "AUTH_ALERT_SEND_FAILED",
          "Peringatan autentikasi gagal dikirim. Akan dicoba pada siklus berikutnya.",
          "ERROR",
          "NOTIFICATION",
        );
    }
  }
  private async cycle(manual: boolean) {
    if ((!manual && this.pauseRequested) || !this.leaseHealthy) return;
    this.busy = true;
    this.controller = new AbortController();
    const signal = this.controller.signal;
    const started = Date.now();
    let run: CheckRun;
    let config: Configuration;
    try {
      run = await this.db.checkRun.create({ data: {} });
      config = await this.db.configuration.findUniqueOrThrow({
        where: { id: "main" },
      });
    } catch (error) {
      this.busy = false;
      this.controller = undefined;
      throw error;
    }
    let available = 0;
    let newProjects = 0;
    let sent = 0;
    try {
      this.scanSignal = signal;
      try {
        await this.bids.sync(
          (request) => this.authorized(request, signal),
          signal,
        );
      } catch (error) {
        if (signal.aborted || (error instanceof UpstreamError && error.auth))
          throw error;
        await this.bids.syncFailure(error);
      }
      await this.bids.notify(config, signal);
      const projects = await this.fetchProjects(signal);
      await this.bids.rememberProjects(projects);
      available = projects.length;
      await this.authNotification(config, true, signal);
      for (const project of projects) {
        if (signal.aborted) throw new Error("Cancelled");
        const inserted = await this.db.notification.createMany({
          skipDuplicates: true,
          data: [
            {
              projectKey: projectKey(project),
              payload:
                project === null
                  ? Prisma.JsonNull
                  : (project as Prisma.InputJsonValue),
              parts: [],
            },
          ],
        });
        newProjects += inserted.count;
      }
      await this.bids.processDiscovered(
        projects,
        { ...config, autoBid: config.autoBid && !manual },
        (request) => this.authorized(request, signal),
        async () =>
          this.bids.rememberProjects(await this.fetchProjects(signal)),
        signal,
      );
      const pending = await this.db.notification.findMany({
        where: { status: { not: "SENT" } },
        orderBy: { createdAt: "asc" },
      });
      for (const notification of pending) {
        if (signal.aborted) throw new Error("Cancelled");
        await this.db.notification.update({
          where: { id: notification.id },
          data: { attempts: { increment: 1 } },
        });
        try {
          let parts: string[];
          let start = notification.nextPart;
          if (plainParts(notification.parts)) parts = notification.parts;
          else {
            const payload = notification.payload;
            const draft =
              isRecord(payload) && Number.isSafeInteger(payload.id)
                ? await this.db.bidDraft.findUnique({
                    where: { projectId: Number(payload.id) },
                    select: { analysis: true },
                  })
                : null;
            parts = [
              projectSummary(
                payload,
                isRecord(draft?.analysis)
                  ? draft.analysis.notification_summary
                  : undefined,
              ),
            ];
            start = 0;
            await this.db.notification.update({
              where: { id: notification.id },
              data: { parts, nextPart: start },
            });
          }
          for (let part = start; part < parts.length; part++) {
            await this.upstream.send(config, parts[part], signal);
            await this.db.notification.update({
              where: { id: notification.id },
              data: { nextPart: part + 1 },
            });
          }
          await this.db.notification.update({
            where: { id: notification.id },
            data: { status: "SENT", sentAt: new Date(), lastError: null },
          });
          sent++;
          await this.audit.record(
            "PROJECT_SENT",
            "Notifikasi proyek dikonfirmasi oleh GOWA.",
            "SUCCESS",
            "NOTIFICATION",
          );
        } catch (error) {
          if (!signal.aborted)
            await this.db.notification.update({
              where: { id: notification.id },
              data: { status: "FAILED", lastError: this.safeError(error) },
            });
          throw error;
        }
      }
      await this.bids.notify(config, signal);
      try {
        await notifyChat(
          this.db,
          threadList(await this.chatRequest("/messages/threads", signal)),
          (id, page) => this.history(id, page, signal),
          (text) => this.upstream.send(config, text, signal),
          signal,
        );
      } catch {
        signal.throwIfAborted();
        await this.audit.record(
          "CHAT_SYNC_FAILED",
          "Chat atau notifikasi WhatsApp belum tersinkron. Akan dicoba pada pengecekan berikutnya.",
          "WARNING",
          "NOTIFICATION",
        );
      }
      await this.db.checkRun.update({
        where: { id: run.id },
        data: {
          status: "SUCCESS",
          available: projects.length,
          newProjects,
          sent,
          completedAt: new Date(),
          durationMs: Date.now() - started,
        },
      });
      await this.db.monitorState.update({
        where: { id: "main" },
        data: {
          lastCheckAt: new Date(),
          lastSuccessAt: new Date(),
          lastError: null,
        },
      });
      await this.audit.record(
        "CHECK_COMPLETED",
        checkCompletedMessage(projects.length, newProjects, sent),
        "SUCCESS",
      );
    } catch (error) {
      const cancelled = signal.aborted;
      const auth = error instanceof UpstreamError && error.auth;
      const message = cancelled
        ? "Pengecekan dibatalkan oleh operator."
        : this.safeError(error);
      if (auth && !cancelled) {
        this.accessToken = undefined;
        await this.db.bilcodeSession.update({
          where: { id: "main" },
          data: { authStatus: "INVALID", lastError: message },
        });
        await this.authNotification(config, false, signal);
      }
      await this.db.checkRun.update({
        where: { id: run.id },
        data: {
          status: cancelled ? "CANCELLED" : auth ? "AUTH_ERROR" : "ERROR",
          available,
          newProjects,
          sent,
          error: message,
          completedAt: new Date(),
          durationMs: Date.now() - started,
        },
      });
      await this.db.monitorState.update({
        where: { id: "main" },
        data: {
          lastCheckAt: new Date(),
          lastError: cancelled ? null : message,
        },
      });
      await this.audit.record(
        cancelled ? "CHECK_CANCELLED" : "CHECK_FAILED",
        message,
        cancelled ? "INFO" : "ERROR",
      );
    } finally {
      this.scanSignal = undefined;
      this.busy = false;
      this.controller = undefined;
    }
  }
  async settings(input: SettingsDto) {
    let url: URL;
    try {
      url = new URL(input.gowaUrl);
    } catch {
      throw new BadRequestException("URL GOWA tidak valid.");
    }
    const allowed = (process.env.GOWA_ALLOWED_HOSTS || "wa.geats.web.id").split(
      ",",
    );
    const localTest =
      process.env.ALLOW_LOCAL_UPSTREAM === "true" &&
      ["localhost", "127.0.0.1"].includes(url.hostname);
    if (
      !allowed.includes(url.hostname) ||
      (!localTest && url.protocol !== "https:") ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== "/"
    ) {
      throw new BadRequestException(
        "Gunakan origin HTTPS GOWA yang diizinkan, tanpa path atau credential pada URL.",
      );
    }
    return this.exclusive(async () => {
      await this.stoppedOnly();
      const { gowaPassword, ...values } = input;
      await this.db.configuration.update({
        where: { id: "main" },
        data: {
          ...values,
          gowaUrl: url.origin,
          ...(gowaPassword
            ? { gowaPasswordEncrypted: this.secrets.encrypt(gowaPassword) }
            : {}),
        },
      });
      await this.db.monitorState.update({
        where: { id: "main" },
        data: { gowaConnected: null, gowaCheckedAt: null },
      });
      await this.audit.record(
        "SETTINGS_UPDATED",
        "Konfigurasi interval, penerima, dan GOWA diperbarui.",
      );
      return this.summary();
    });
  }
  async testConnection() {
    const config = await this.db.configuration.findUniqueOrThrow({
      where: { id: "main" },
    });
    try {
      const connected = await this.upstream.connection(config);
      await this.db.monitorState.update({
        where: { id: "main" },
        data: { gowaConnected: connected, gowaCheckedAt: new Date() },
      });
      await this.audit.record(
        "GOWA_CONNECTION_CHECKED",
        connected
          ? "Device GOWA terhubung dan login."
          : "Device GOWA belum terhubung.",
        connected ? "SUCCESS" : "WARNING",
      );
      return { connected };
    } catch (error) {
      await this.db.monitorState.update({
        where: { id: "main" },
        data: { gowaConnected: false, gowaCheckedAt: new Date() },
      });
      await this.audit.record(
        "GOWA_CONNECTION_FAILED",
        this.safeError(error),
        "ERROR",
      );
      throw new BadRequestException(this.safeError(error));
    }
  }
  async testMessage() {
    const config = await this.db.configuration.findUniqueOrThrow({
      where: { id: "main" },
    });
    try {
      await this.upstream.send(
        config,
        "Pesan percobaan Bilcode Monitoring. Koneksi WhatsApp berhasil.",
      );
      await this.audit.record(
        "TEST_MESSAGE_SENT",
        "Pesan percobaan dikonfirmasi oleh GOWA.",
        "SUCCESS",
        "NOTIFICATION",
      );
      return {
        message: "GOWA mengonfirmasi pesan percobaan berhasil dikirim.",
      };
    } catch (error) {
      await this.audit.record(
        "TEST_MESSAGE_FAILED",
        this.safeError(error),
        "ERROR",
        "NOTIFICATION",
      );
      throw new BadRequestException(this.safeError(error));
    }
  }
}
