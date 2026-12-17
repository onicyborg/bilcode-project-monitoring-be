import { setTimeout as delay } from "node:timers/promises";

export async function fetchReference(
  url: URL,
  signal: AbortSignal,
  timeoutMs: number,
  headers?: Record<string, string>,
) {
  const request = () =>
    fetch(url, {
      headers,
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
    });
  try {
    const response = await request();
    if (
      ![408, 500, 502, 503, 504].includes(response.status) ||
      response.headers.has("retry-after")
    )
      return response;
    await response.body?.cancel();
  } catch (error) {
    if (!(
      error instanceof TypeError ||
      (error instanceof Error && error.name === "TimeoutError")
    ))
      throw error;
  }
  await delay(500, undefined, { signal });
  return request();
}
