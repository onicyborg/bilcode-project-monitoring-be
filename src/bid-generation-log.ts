import { draftFailure } from "./draft-failure";

export function logText(value: string, limit: number) {
  for (const [name, secret] of Object.entries(process.env)) {
    if (
      /SECRET|PASSWORD|TOKEN|KEY|DATABASE_URL/.test(name) &&
      secret &&
      secret.length >= 6
    )
      value = value.replaceAll(secret, "[disamarkan]");
  }
  value = value
    .replace(
      /data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+/gi,
      "[gambar dikirim ke AI]",
    )
    .replace(/Bearer\s+[a-z0-9._~+\/-]{12,}={0,2}/gi, "Bearer [disamarkan]")
    .replace(
      /\b(?:vk-[a-f0-9-]{36}|npg_[A-Za-z0-9]+|gh[opusr]_[A-Za-z0-9]+)\b/g,
      "[disamarkan]",
    )
    .replace(
      /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,
      "[disamarkan]",
    )
    .replace(/\u0000/g, "")
    .replace(
      /([?&](?:token|signature|x-amz-signature|x-amz-credential)=)[^&\s"\\]+/gi,
      "$1[disamarkan]",
    );
  return value.length > limit
    ? value.slice(0, limit) + "\n[log dipotong]"
    : value;
}

export function generationReason(error: unknown, cancelled: boolean) {
  if (error instanceof Error && !cancelled) {
    const details: Record<string, string> = {
      "Invalid AI duration":
        "Estimasi harus bilangan bulat dalam batas waktu proyek dan sama dengan worker_analysis.estimated_days.",
      "Invalid AI classification":
        "Klasifikasi harus berupa boolean dengan alasan yang terisi.",
      "Invalid AI proposal": "Objek bid atau worker_analysis tidak tersedia.",
      "Invalid AI text":
        "Salah satu kolom teks kosong, terlalu pendek, terlalu panjang, atau bertipe salah.",
      "Invalid AI list":
        "Daftar fitur atau teknologi kosong, terlalu panjang, atau bertipe salah.",
      "Invalid AI JSON": "Respons model bukan JSON yang valid.",
      "Invalid AI content":
        "Isi respons kosong, bukan teks, atau melebihi batas.",
      "Invalid AI completion":
        "Penyedia tidak menandai respons sebagai selesai.",
    };
    if (Object.hasOwn(details, error.message)) return details[error.message];
  }
  return draftFailure(error, cancelled);
}
