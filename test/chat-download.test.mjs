import assert from "node:assert/strict";
import { test } from "node:test";
import { downloadAttachment } from "../dist/chat-download.js";
const source =
  "https://api.bilcode.id/api/attachments/messages/sample?signature=fixture";
const target =
  "https://80568a6ba4374bfc6f3a34f1b1517bbc.r2.cloudflarestorage.com/bilcode-storage-private/messages/file?signature=sample";
test("streams attachment bytes through the signed redirect without forwarding credentials", async () => {
  const calls = [];
  const stream = await downloadAttachment(source, async (url, opts) => {
    calls.push(url.href);
    assert.equal(opts.redirect, "manual");
    assert.equal(opts.credentials, "omit");
    assert.equal(opts.headers, undefined);
    return calls.length === 1
      ? Response.redirect(target, 302)
      : new Response(new Uint8Array([0, 1, 255]));
  });
  assert.deepEqual(
    [...new Uint8Array(await new Response(stream).arrayBuffer())],
    [0, 1, 255],
  );
  assert.deepEqual(calls, [source, target]);
});
test("rejects untrusted redirects and bounds redirect loops", async () => {
  for (const [destination, count] of [
    ["http://127.0.0.1/private", 1],
    [target.replace("private/messages", "other"), 1],
    [source, 4],
  ]) {
    let calls = 0;
    await assert.rejects(
      downloadAttachment(source, async () => {
        calls++;
        return Response.redirect(destination, 302);
      }),
    );
    assert.equal(calls, count);
  }
});
