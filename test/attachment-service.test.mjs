import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { Attachments, attachmentTarget } from "../dist/attachments.js";
import { evidenceIssues } from "../dist/attachment-analysis.js";

const url = "https://cdn.bilcode.id/project-references/fixture.docx";
const fixture = () =>
  execFileSync("python3", [
    "-c",
    `import io,zipfile,sys
from PIL import Image
img=io.BytesIO();Image.new('RGB',(80,80),'white').save(img,format='PNG')
b=io.BytesIO()
with zipfile.ZipFile(b,'w') as z:
 z.writestr('word/document.xml','<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Video YouTube dan tujuh analisis wajib.</w:t></w:r></w:p></w:body></w:document>')
 z.writestr('word/media/test.png',img.getvalue())
sys.stdout.buffer.write(b.getvalue())`,
  ]);
test("production attachment reader extracts embedded images, caches by content, and changes digest when content changes", async () => {
  const original = global.fetch;
  let bytes = fixture(),
    hits = 0;
  const records = new Map();
  const db = {
    attachmentCache: {
      findUnique: async ({ where }) => records.get(where.key),
      upsert: async ({ create }) => {
        hits++;
        records.set(create.key, create);
      },
      deleteMany: async () => ({ count: 0 }),
    },
  };
  global.fetch = async () => new Response(bytes);
  try {
    const reader = new Attachments(db);
    const payload = { reference_files: [{ name: "requirements.docx", url }] };
    const signal = new AbortController().signal;
    const a = await reader.collect(payload, signal);
    assert.equal(a.notes.length, 0);
    assert.match(a.sources[0].text, /tujuh analisis/);
    assert.equal(a.sources[0].images.length, 1);
    const b = await reader.collect(payload, signal);
    assert.equal(a.digest, b.digest);
    assert.equal(hits, 1);
    bytes = Buffer.from("bad document");
    const c = await reader.collect(payload, signal);
    assert.notEqual(a.digest, c.digest);
    assert.ok(c.notes.length > 0);
  } finally {
    global.fetch = original;
  }
});
test("source validator rejects forged evidence and incomplete references", () => {
  const context = {
    notes: [],
    sources: [
      {
        id: "file-1",
        name: "doc",
        text: "Video YouTube dan tujuh analisis wajib.",
        images: [],
        notes: [],
      },
    ],
  };
  assert.equal(
    evidenceIssues(
      {
        requirements: [
          { source_id: "file-1", quote: "Video YouTube", requirement: "Video" },
        ],
        uncertainties: [],
      },
      context,
    ).length,
    0,
  );
  assert.ok(
    evidenceIssues(
      {
        requirements: [
          {
            source_id: "file-1",
            quote: "Fabricated requirement",
            requirement: "fake",
          },
        ],
        uncertainties: [],
      },
      context,
    ).some((s) => s.includes("Kutipan")),
  );
  assert.ok(
    evidenceIssues({ requirements: [], uncertainties: [] }, context).some((s) =>
      s.includes("bukti"),
    ),
  );
  assert.throws(() => attachmentTarget("http://127.0.0.1/secret"));
  assert.throws(() =>
    attachmentTarget("https://cdn.bilcode.id/project-references/file.zip"),
  );
});

test("saved edits survive changed attachment context until explicit regeneration", async () => {
  const { Bids } = await import("../dist/bids.js");
  let updates = 0;
  const { projectVersion } = await import("../dist/bids.js");
  const payload = { id: 1, title: "project", deadline: "2099-01-01" };
  const previous = {
    edited: true,
    version: projectVersion(payload),
    state: "READY",
    attachmentDigest: "old",
  };
  const db = {
    bidProject: { findUniqueOrThrow: async () => ({ payload }) },
    bidDraft: {
      findUnique: async () => previous,
      upsert: async () => {
        updates++;
      },
    },
  };
  const service = new Bids(
    db,
    {},
    {},
    { collect: async () => ({ digest: "changed", sources: [], notes: [] }) },
  );
  await assert.rejects(
    service.prepare(1, new AbortController().signal, true),
    /Payload edit tetap tersimpan/,
  );
  assert.equal(updates, 0);
});

test("PDF production path extracts text and renders page imagery with bounded tools", async () => {
  const pdf = execFileSync("python3", [
    "-c",
    `import sys
content=b'BT /F1 18 Tf 50 750 Td (Seven analyses and a video are required.) Tj ET'
objects=[b'<< /Type /Catalog /Pages 2 0 R >>',b'<< /Type /Pages /Kids [3 0 R] /Count 1 >>',b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',b'<< /Length '+str(len(content)).encode()+b' >>\\nstream\\n'+content+b'\\nendstream']
out=b'%PDF-1.4\\n';offsets=[0]
for i,obj in enumerate(objects,1):
 offsets.append(len(out));out+=str(i).encode()+b' 0 obj\\n'+obj+b'\\nendobj\\n'
x=len(out);out+=b'xref\\n0 6\\n0000000000 65535 f \\n'
for off in offsets[1:]:out+=('%010d 00000 n \\n'%off).encode()
out+=b'trailer\\n<< /Size 6 /Root 1 0 R >>\\nstartxref\\n'+str(x).encode()+b'\\n%%EOF'
sys.stdout.buffer.write(out)`,
  ]);
  const original = global.fetch;
  global.fetch = async () => new Response(pdf);
  try {
    const db = {
      attachmentCache: {
        findUnique: async () => null,
        upsert: async () => {},
        deleteMany: async () => {},
      },
    };
    const result = await new Attachments(db).collect(
      {
        reference_files: [
          {
            name: "Requirements.pdf",
            url: "https://cdn.bilcode.id/project-references/fixture.pdf",
          },
        ],
      },
      new AbortController().signal,
    );
    assert.equal(result.notes.length, 0);
    assert.match(result.sources[0].text, /Seven analyses/);
    assert.equal(result.sources[0].images.length, 1);
  } finally {
    global.fetch = original;
  }
});

test("Hermes resolves paginated Drive folders and reports inaccessible references", async (t) => {
  const originalFetch = global.fetch;
  const originalKey = process.env.GOOGLE_DRIVE_API_KEY;
  process.env.GOOGLE_DRIVE_API_KEY = "fixture-key";
  t.after(() => {
    global.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.GOOGLE_DRIVE_API_KEY;
    else process.env.GOOGLE_DRIVE_API_KEY = originalKey;
  });
  const file = (id, name, mimeType = "text/plain") => ({ id, name, mimeType });
  global.fetch = async (target, options) => {
    const url = new URL(target);
    assert.equal(url.origin, "https://www.googleapis.com");
    assert.equal(options.headers["x-goog-api-key"], "fixture-key");
    if (url.pathname.endsWith("/brief") || url.pathname.endsWith("/notes"))
      return new Response("Persyaratan pengerjaan dari file uji.");
    const q = url.searchParams.get("q");
    if (q.startsWith("'root'")) {
      assert.equal(
        options.headers["X-Goog-Drive-Resource-Keys"],
        "root/rootKey",
      );
      return url.searchParams.has("pageToken")
        ? Response.json({ files: [file("brief", "Brief.txt")] })
        : Response.json({
            files: [
              file("child", "Detail", "application/vnd.google-apps.folder"),
            ],
            nextPageToken: "next",
          });
    }
    if (q.startsWith("'child'"))
      return Response.json({ files: [file("notes", "Catatan.txt")] });
    return new Response(null, { status: 403 });
  };
  const db = {
    attachmentCache: {
      findUnique: async () => null,
      upsert: async () => {},
      deleteMany: async () => {},
    },
  };
  const result = await new Attachments(db).collect(
    {
      description:
        "Lihat https://drive.google.com/drive/folders/root?resourcekey=rootKey dan https://drive.google.com/drive/folders/locked.",
    },
    new AbortController().signal,
    true,
    true,
  );
  assert.equal(result.sources.length, 3);
  assert.match(
    result.sources.find((source) => source.name === "Detail/Catatan.txt").text,
    /Persyaratan/,
  );
  assert.ok(
    result.sources.find((source) => source.name === "Brief.txt").original.bytes
      .length,
  );
  assert.match(
    result.sources.find((source) => source.url.endsWith("/locked")).driveIssue,
    /tidak dapat diakses/,
  );
});

test("Hermes keeps six references when the project has more than six", async (t) => {
  const reader = new Attachments({
    attachmentCache: { deleteMany: async () => ({ count: 0 }) },
  });
  const refs = Array.from({ length: 7 }, (_, i) => ({
    url: "http://localhost/" + i,
  }));
  const result = await reader.collect(
    { reference_files: refs },
    new AbortController().signal,
    true,
  );
  assert.equal(result.sources.length, 6);
  assert.match(result.notes[0], /1 referensi tambahan/);
});
test("CDN download retries a temporary outage but never retries denied access", async (t) => {
  const { readDownload } = await import("../dist/attachments.js");
  const url = new URL("https://cdn.bilcode.id/project-references/file.pdf");
  const codes = [503, 200, 403];
  const mock = t.mock.method(
    globalThis,
    "fetch",
    async () => new Response("test", { status: codes.shift() }),
  );
  assert.equal(
    (await readDownload(url, new AbortController().signal)).toString(),
    "test",
  );
  await assert.rejects(readDownload(url, new AbortController().signal));
  assert.equal(mock.mock.callCount(), 3);
});
