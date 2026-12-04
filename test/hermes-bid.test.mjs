import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { isPublicIPv4 } from "../dist/public-reference.js";
import { projectSummary } from "../dist/notification-summary.js";
import { Bids } from "../dist/bids.js";

test("Hermes gets one request with source files and returns a validated draft, while incomplete evidence requires review", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "hermes-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const keyFile = join(root, "key");
  await writeFile(keyFile, "test-hermes-api-key");
  const vars = {
    HERMES_BID_BASE_URL: "http://hermes.invalid/v1",
    HERMES_BID_JOB_DIR: root,
    HERMES_BID_KEY_FILE: keyFile,
  };
  for (const [name, value] of Object.entries(vars)) {
    const previous = process.env[name];
    process.env[name] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
  }
  const logs = [];
  const bids = new Bids(
    { bidGenerationLog: { create: async ({ data }) => logs.push(data) } },
    {},
    {},
  );
  const source = {
    id: "file-1",
    name: "Referensi",
    url: "https://example.com",
    text: "Rak ZEBRA wajib tampil.",
    images: [],
    notes: [],
    link: true,
    original: { bytes: Buffer.from("fixture"), extension: ".txt" },
  };
  let folder;
  const provider = t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, "http://hermes.invalid/v1/chat/completions");
    assert.equal(init.headers.Authorization, "Bearer test-hermes-api-key");
    const body = JSON.parse(init.body);
    assert.match(body.messages[0].content, /skill generate-bid/);
    folder = body.messages[0].content.match(
      /Folder pekerjaan ini: (.+?)\. Baca/,
    )[1];
    assert.equal(await readFile(join(folder, "file-1.txt"), "utf8"), "fixture");
    assert.equal(
      await readFile(join(folder, "references.txt"), "utf8"),
      "https://example.com\n",
    );
    assert.doesNotMatch(init.body, /"original":/);
    return Response.json({
      choices: [
        {
          finish_reason: "stop",
          message: {
            content: JSON.stringify({
              is_system_development: true,
              reason: "Aplikasi web",
              sources_review: [],
              notification_summary: [
                "Aplikasi web inventaris dengan tampilan rak.",
              ],
              requirements: [
                {
                  source_id: "file-1",
                  quote: "Rak ZEBRA wajib tampil.",
                  requirement: "Tampilkan rak",
                },
              ],
              uncertainties: [],
              bid: {
                proposed_amount: 0,
                estimated_days: 1,
                proposal:
                  "Saya akan membuat aplikasi inventaris web sesuai kebutuhan proyek.",
                worker_analysis: {
                  estimated_days: 1,
                  features: ["Inventaris"],
                  tech_stack: ["React"],
                  technical_notes: "Uji tampilan rak",
                  client_clarifications: "Mohon konfirmasi akses.",
                  additional_notes: "Lingkup sesuai brief.",
                },
              },
            }),
          },
        },
      ],
    });
  });
  const deadline = new Date(Date.now() + 86400000 * 10)
    .toISOString()
    .slice(0, 10);
  const draft = await bids.generate(
    { id: 42, deadline, description: "Inventaris" },
    new AbortController().signal,
    { sources: [source], notes: [], digest: "fixture" },
  );
  assert.equal(provider.mock.callCount(), 1);
  assert.equal(draft.proposal.proposed_amount, 0);
  assert.equal(draft.analysis.engine, "Hermes");
  assert.deepEqual(draft.analysis.notification_summary, [
    "Aplikasi web inventaris dengan tampilan rak.",
  ]);
  assert.match(draft.reviewNotes[0], /belum menyelesaikan/);
  assert.equal(logs[0].status, "REVIEW");
  assert.doesNotMatch(logs[0].prompt, /test-hermes-api-key/);
  await assert.rejects(access(folder));
});

test("public references allow WordPress while blocking private and reserved IPv4", () => {
  for (const address of ["192.0.78.12", "192.0.78.13"])
    assert.equal(isPublicIPv4(address), true);
  for (const address of [
    "127.0.0.1",
    "169.254.169.254",
    "192.168.1.1",
    "192.0.0.7",
    "192.0.2.1",
    "198.51.100.1",
  ])
    assert.equal(isPublicIPv4(address), false);
});
test("WhatsApp uses at most three Hermes points and skips JSON-like output", () => {
  const message = projectSummary(
    { id: 704, title: "WordPress", description: "Long raw brief" },
    [
      "Buat halaman katalog.",
      '{"bad":"value"}',
      "Periksa tampilan mobile.",
      "Siapkan panduan.",
      "Poin tambahan.",
    ],
  );
  assert.match(message, /• Buat halaman katalog\./);
  assert.doesNotMatch(message, /Long raw brief|bad|Poin tambahan/);
  assert.match(message, /bids\?project=704/);
});
