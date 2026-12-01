import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  attachmentUrl,
  download,
  extract,
  maxBytes,
} from "../scripts/attachment-analysis/reader.mjs";

test("attachment reader rejects private targets, redirects and oversized streamed bodies", async () => {
  for (const url of [
    "http://cdn.bilcode.id/project-references/a.pdf",
    "https://localhost/a.pdf",
    "https://cdn.bilcode.id.evil.test/project-references/a.pdf",
    "https://cdn.bilcode.id/other/a.pdf",
    "https://user:pass@cdn.bilcode.id/project-references/a.pdf",
  ])
    assert.throws(() => attachmentUrl(url));
  const url = "https://cdn.bilcode.id/project-references/a.pdf";
  await assert.rejects(
    download(url, new AbortController().signal, async (_, options) => {
      assert.equal(options.redirect, "error");
      return new Response(new Uint8Array(maxBytes + 1));
    }),
    /size limit/,
  );
});
test("DOCX extraction preserves paragraph and table text without executing embedded content", async () => {
  const bytes = execFileSync("python3", [
    "-c",
    `import io,zipfile,sys
b=io.BytesIO()
with zipfile.ZipFile(b,'w') as z:
 z.writestr('word/document.xml','<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Report requirements</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>Seven analyses</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>')
 z.writestr('word/media/image1.png',b'placeholder')
sys.stdout.buffer.write(b.getvalue())`,
  ]);
  const result = await extract(bytes, ".docx");
  assert.match(result.text, /Report requirements\nSeven analyses/);
  assert.equal(result.embeddedImages, 1);
});
test("unreadable, unsupported and oversized attachments cannot produce context", async () => {
  await assert.rejects(extract(Buffer.from("fake"), ".pdf"), /signature/);
  await assert.rejects(extract(Buffer.from("fake"), ".docx"), /signature/);
  await assert.rejects(extract(Buffer.from("fake"), ".jpg"), /signature/);
  await assert.rejects(extract(Buffer.from("fake"), ".zip"), /Unsupported/);
  await assert.rejects(
    extract(Buffer.alloc(maxBytes + 1), ".docx"),
    /size limit/,
  );
});
test("DOCX decompression budget is enforced before parsing", async () => {
  const bytes = execFileSync("python3", [
    "-c",
    `import io,zipfile,sys
b=io.BytesIO()
with zipfile.ZipFile(b,'w',zipfile.ZIP_DEFLATED) as z:z.writestr('word/document.xml','x'*(21*1024*1024))
sys.stdout.buffer.write(b.getvalue())`,
  ]);
  await assert.rejects(extract(bytes, ".docx"));
});
