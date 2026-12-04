import { lookup } from "node:dns/promises";
import { request } from "node:https";

export function isPublicIPv4(address: string) {
  const [a, b, c] = address.split(".").map(Number);
  return (
    a > 0 &&
    a < 224 &&
    ![10, 127].includes(a) &&
    !(a === 100 && b >= 64 && b <= 127) &&
    !(a === 169 && b === 254) &&
    !(a === 172 && b >= 16 && b <= 31) &&
    !(
      a === 192 &&
      (b === 168 || (b === 0 && [0, 2].includes(c)) || (b === 88 && c === 99))
    ) &&
    !(a === 198 && ([18, 19].includes(b) || (b === 51 && c === 100))) &&
    !(a === 203 && b === 0 && c === 113)
  );
}

export async function downloadPublicReference(
  raw: string,
  parent: AbortSignal,
) {
  const signal = AbortSignal.any([parent, AbortSignal.timeout(15000)]);
  let url = new URL(raw);
  for (let hop = 0; hop < 4; hop++) {
    if (url.protocol !== "https:" || url.port || url.username || url.password)
      throw Error("HTTPS publik diperlukan");
    const addresses = await lookup(url.hostname, { family: 4, all: true });
    if (
      !addresses.length ||
      addresses.some(({ address }) => !isPublicIPv4(address))
    )
      throw Error("Alamat referensi bukan IP publik");
    const [{ address }] = addresses;
    const response = await new Promise<import("node:http").IncomingMessage>(
      (resolve, reject) => {
        const req = request(
          url,
          {
            family: 4,
            signal,
            lookup: (_host, _options, callback) => callback(null, address, 4),
          },
          resolve,
        );
        req.on("error", reject);
        req.end();
      },
    );
    if (
      [301, 302, 303, 307, 308].includes(response.statusCode || 0) &&
      response.headers.location
    ) {
      response.destroy();
      url = new URL(response.headers.location, url);
      continue;
    }
    if (response.statusCode !== 200) {
      response.destroy();
      throw Error("Referensi tidak tersedia");
    }
    const chunks: Buffer[] = [];
    let length = 0;
    for await (const chunk of response) {
      length += chunk.length;
      if (length > 8 * 1024 * 1024) throw Error("Referensi terlalu besar");
      chunks.push(chunk);
    }
    return {
      bytes: Buffer.concat(chunks),
      kind: response.headers["content-type"]
        ?.split(";")[0]
        .trim()
        .toLowerCase(),
    };
  }
  throw Error("Terlalu banyak redirect");
}
