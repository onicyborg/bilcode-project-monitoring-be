import {
  BadRequestException,
  Injectable,
  OnModuleDestroy,
  OnModuleInit,
} from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile, readFile, open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UploadMetaDto } from "./dto";

export function uploadKind(mime: string) {
  return mime.startsWith("image/")
    ? "image"
    : mime.startsWith("video/")
      ? "video"
      : "file";
}
export function checkSize(mime: string, size: number) {
  const limit = { image: 5, video: 100, file: 10 }[uploadKind(mime)];
  if (!size || size > limit * 1048576)
    throw new BadRequestException(`Maksimum ${limit} MB untuk berkas ini.`);
}
type Entry = {
  thread: number;
  meta: UploadMetaDto;
  path: string;
  offset: number;
  expires: number;
  busy: boolean;
};
@Injectable()
export class ChatUploads implements OnModuleInit, OnModuleDestroy {
  private dir = "";
  private forwarding = false;
  private readonly entries = new Map<string, Entry>();
  private timer?: NodeJS.Timeout;
  async onModuleInit() {
    this.dir = await mkdtemp(join(tmpdir(), "bilcode-room-upload-"));
    this.timer = setInterval(() => {
      void this.expire().catch(() => {});
    }, 60000);
    this.timer.unref();
  }
  async onModuleDestroy() {
    clearInterval(this.timer);
    if (this.dir) await rm(this.dir, { recursive: true, force: true });
  }
  private async expire() {
    for (const [key, item] of this.entries)
      if (!item.busy && item.expires < Date.now()) {
        await rm(item.path, { force: true });
        this.entries.delete(key);
      }
  }
  async start(thread: number, meta: UploadMetaDto) {
    checkSize(meta.mime_type, meta.size);
    if (this.entries.size >= 8)
      throw new BadRequestException("Slot unggah penuh. Coba lagi sebentar.");
    const key = randomUUID(),
      path = join(this.dir, key);
    const entry = {
      thread,
      meta,
      path,
      offset: 0,
      expires: Date.now() + 900000,
      busy: true,
    };
    this.entries.set(key, entry);
    try {
      await writeFile(path, "", { flag: "wx", mode: 0o600 });
    } catch (e) {
      this.entries.delete(key);
      throw e;
    } finally {
      entry.busy = false;
    }
    return { key };
  }
  private get(thread: number, key: string) {
    const e = this.entries.get(key);
    if (!e || e.thread !== thread || e.expires < Date.now() || e.busy)
      throw new BadRequestException("Unggahan tidak tersedia.");
    return e;
  }
  async chunk(
    thread: number,
    key: string,
    offset: number,
    bytes: Buffer | undefined,
  ) {
    const e = this.get(thread, key);
    if (
      !bytes?.length ||
      offset !== e.offset ||
      offset + bytes.length > e.meta.size
    )
      throw new BadRequestException("Urutan potongan berkas tidak sesuai.");
    e.busy = true;
    try {
      const f = await open(e.path, "r+");
      try {
        const result = await f.write(bytes, 0, bytes.length, offset);
        if (result.bytesWritten !== bytes.length)
          throw Error("Incomplete write");
      } finally {
        await f.close();
      }
      e.offset += bytes.length;
      e.expires = Date.now() + 900000;
      return { offset: e.offset };
    } finally {
      e.busy = false;
    }
  }
  async finish<T>(
    thread: number,
    key: string,
    upload: (blob: Blob, meta: UploadMetaDto) => Promise<T>,
  ) {
    const e = this.get(thread, key);
    if (this.forwarding)
      throw new BadRequestException(
        "Masih ada unggahan yang sedang diteruskan. Coba kembali sebentar lagi.",
      );
    if (e.offset !== e.meta.size)
      throw new BadRequestException("Berkas belum lengkap.");
    e.busy = true;
    this.forwarding = true;
    try {
      return await upload(
        new Blob([await readFile(e.path)], { type: e.meta.mime_type }),
        e.meta,
      );
    } finally {
      this.forwarding = false;
      this.entries.delete(key);
      await rm(e.path, { force: true });
    }
  }
}
