import { BadRequestException, BadGatewayException } from "@nestjs/common";

const storageOrigin =
  "https://80568a6ba4374bfc6f3a34f1b1517bbc.r2.cloudflarestorage.com";

function allowed(url: URL, redirected: boolean) {
  if (url.username || url.password) return false;
  if (url.origin === "https://cdn.bilcode.id") return true;
  if (url.origin === "https://api.bilcode.id")
    return (
      url.pathname.startsWith("/storage/") ||
      url.pathname.startsWith("/api/attachments/messages/")
    );
  return (
    redirected &&
    url.origin === storageOrigin &&
    url.pathname.startsWith("/bilcode-storage-private/messages/")
  );
}

// Signed URLs carry their own authorization. Never forward panel or Bilcode credentials.
export async function downloadAttachment(
  raw: string,
  request: typeof fetch = fetch,
) {
  let url = URL.parse(raw);
  if (!url || !allowed(url, false))
    throw new BadRequestException(
      "Alamat penyimpanan lampiran tidak dikenali.",
    );
  const signal = AbortSignal.timeout(120000);
  for (let hop = 0; hop <= 3; hop++) {
    let response: Response;
    try {
      response = await request(url, {
        redirect: "manual",
        credentials: "omit",
        signal,
      });
    } catch {
      throw new BadGatewayException(
        "Penyimpanan lampiran tidak dapat dihubungi.",
      );
    }
    if (response.ok && response.body) return response.body;
    await response.body?.cancel();
    const location = response.headers.get("location");
    if (!location || ![301, 302, 303, 307, 308].includes(response.status))
      break;
    const next = URL.parse(location, url);
    if (!next || !allowed(next, true)) break;
    url = next;
  }
  throw new BadGatewayException(
    "Lampiran tidak dapat diunduh. Segarkan percakapan lalu coba lagi.",
  );
}
