import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { isPublicIPv4 } from "../dist/public-reference.js";
import { projectSummary } from "../dist/notification-summary.js";
import { Bids } from "../dist/bids.js";
import { evidenceIssues } from "../dist/attachment-analysis.js";

async function verifyHermes(t, invalidResponses) {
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
  let requests = 0;
  const provider = t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, "http://hermes.invalid/v1/chat/completions");
    assert.equal(init.headers.Authorization, "Bearer test-hermes-api-key");
    const body = JSON.parse(init.body);
    assert.match(body.messages[0].content, /skill generate-bid/);
    assert.match(body.messages[0].content, /notification_analysis/);
    if (++requests > 1)
      assert.match(body.messages[0].content, /kurung penutup objek utama/);
    folder = body.messages[0].content.match(
      /Folder pekerjaan ini: (.+?)\. Baca/,
    )[1];
    assert.equal(await readFile(join(folder, "file-1.txt"), "utf8"), "fixture");
    assert.equal(
      await readFile(join(folder, "references.txt"), "utf8"),
      "https://example.com\n",
    );
    assert.doesNotMatch(init.body, /"original":/);
    const omitClosingBrace = requests <= invalidResponses;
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
              notification_analysis: {
                overview: "Membuat aplikasi inventaris.",
                tasks: ["Bangun tampilan rak."],
                deliverables: "Aplikasi web yang dapat diuji.",
                reference_findings: "Rak ZEBRA wajib tampil.",
                clarifications: "Konfirmasi format data inventaris.",
              },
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
            }).slice(0, omitClosingBrace ? -1 : undefined),
          },
        },
      ],
    });
  });
  const deadline = new Date(Date.now() + 86400000 * 10)
    .toISOString()
    .slice(0, 10);
  const pending = bids.generate(
    { id: 42, deadline, description: "Inventaris" },
    new AbortController().signal,
    { sources: [source], notes: [], digest: "fixture" },
  );
  if (invalidResponses === 2) {
    await assert.rejects(pending, /Invalid AI JSON/);
    assert.equal(provider.mock.callCount(), 2);
    assert.deepEqual(
      logs.map((log) => log.status),
      ["RETRY", "FAILED"],
    );
    return;
  }
  const draft = await pending;
  assert.equal(provider.mock.callCount(), 1 + invalidResponses);
  assert.equal(draft.proposal.proposed_amount, 0);
  assert.equal(draft.analysis.engine, "Hermes");
  assert.deepEqual(draft.analysis.notification_summary, [
    "Aplikasi web inventaris dengan tampilan rak.",
  ]);
  assert.equal(
    draft.analysis.notification_analysis.deliverables,
    "Aplikasi web yang dapat diuji.",
  );
  const text = projectSummary(
    { id: 42, title: "Inventaris" },
    {
      ...draft,
      state: "READY",
      proposalPayload: draft.proposal,
      lastError: null,
    },
  );
  for (const phrase of [
    "Membuat aplikasi inventaris.",
    "• Bangun tampilan rak.",
    "Hasil yang diminta: Aplikasi web yang dapat diuji.",
    "Temuan lampiran: Rak ZEBRA wajib tampil.",
    "Perlu dikonfirmasi: Konfirmasi format data inventaris.",
  ])
    assert.ok(text.includes(phrase), phrase);
  assert.match(draft.reviewNotes[0], /belum menyelesaikan/);
  assert.deepEqual(
    logs.map((log) => log.status),
    invalidResponses ? ["RETRY", "REVIEW"] : ["REVIEW"],
  );
  assert.doesNotMatch(logs[0].prompt, /test-hermes-api-key/);
  await assert.rejects(access(folder));
}

for (const [label, invalidResponses] of [
  ["valid JSON is accepted on the first request", 0],
  ["JSON with a missing closing brace is retried once", 1],
  ["malformed JSON fails after the single retry", 2],
]) {
  test(`Hermes receives source files and ${label}`, (t) =>
    verifyHermes(t, invalidResponses));
}

test("OCR from a visual reference can be covered without inventing textual requirements", () => {
  const source = {
    id: "file-1",
    name: "flyer.jpeg",
    url: "https://example.com/flyer.jpeg",
    text: "Example flyer for social media",
    images: ["fixture"],
    notes: [],
  };
  const analysis = {
    uncertainties: [],
    requirements: [],
    visual_findings: [
      {
        source_id: source.id,
        observation: "Flyer dengan ikon dan judul.",
        uncertain: false,
      },
    ],
  };
  const context = { digest: "fixture", sources: [source], notes: [] };
  assert.deepEqual(evidenceIssues(analysis, context), []);
  assert.match(
    evidenceIssues({ ...analysis, visual_findings: [] }, context)[0],
    /bukti pembacaan visual/,
  );
  const spec = {
    ...source,
    name: "spec.pdf",
    url: "https://example.com/spec.pdf",
  };
  assert.match(
    evidenceIssues(analysis, { ...context, sources: [spec] })[0],
    /bukti pembacaan belum tersedia/,
  );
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
    {
      state: "READY",
      analysis: {
        notification_summary: [
          "Buat halaman katalog.",
          '{"bad":"value"}',
          "Periksa tampilan mobile.",
          "Siapkan panduan.",
          "Poin tambahan.",
        ],
      },
      proposalPayload: null,
      lastError: null,
    },
  );
  assert.match(message, /• Buat halaman katalog\./);
  assert.doesNotMatch(message, /Long raw brief|bad|Poin tambahan/);
  assert.match(message, /bids\?project=704/);
});

async function autoScenario(t, reply, context) {
  const root = await mkdtemp(join(tmpdir(), "auto-hermes-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const keyFile = join(root, "key");
  await writeFile(keyFile, "fixture-key");
  for (const [name, value] of Object.entries({
    HERMES_BID_BASE_URL: "http://hermes.invalid",
    HERMES_BID_KEY_FILE: keyFile,
    HERMES_BID_JOB_DIR: root,
  })) {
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
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, "http://hermes.invalid/chat/completions");
    const value = {
      is_system_development: true,
      reason: "Website",
      requirements: [],
      uncertainties: [],
      sources_review: [],
      bid: {
        proposed_amount: 0,
        estimated_days: 1,
        proposal: "Saya akan membuat halaman katalog produk yang responsif.",
        worker_analysis: {
          features: ["Katalog"],
          tech_stack: ["React"],
          estimated_days: 1,
          technical_notes: "Uji tampilan.",
          client_clarifications: "Mohon kirim ulang lampiran.",
          additional_notes: "Sesuai brief.",
        },
      },
    };
    const response = reply(
      ++calls,
      value,
      JSON.parse(init.body).messages[0].content,
    );
    return (
      response ??
      Response.json({
        choices: [
          {
            finish_reason: "stop",
            message: { content: JSON.stringify(value) },
          },
        ],
      })
    );
  });
  const pending = bids.generate(
    { id: 21, deadline: "2099-01-01" },
    new AbortController().signal,
    context,
    undefined,
    { autoBid: true, attempts: 0, development: false },
  );
  return { logs, pending };
}

test("Hermes auto development corrects duration through attempt five", async (t) => {
  const { logs, pending } = await autoScenario(t, (i, v, prompt) => {
    if (i < 5) v.bid.estimated_days = 0;
    if (i > 1) assert.match(prompt, /Estimasi harus/);
  });
  assert.equal((await pending).proposal.estimated_days, 1);
  assert.deepEqual(
    logs.map((l) => l.status),
    ["RETRY", "RETRY", "RETRY", "RETRY", "SUCCESS"],
  );
});
test("Hermes never exceeds five attempts or accepts an invalid bid", async (t) => {
  const { logs, pending } = await autoScenario(t, (_, v) => {
    v.bid.proposal = "";
  });
  await assert.rejects(pending, /Invalid AI text/);
  assert.equal(logs.length, 5);
  assert.equal(logs.at(-1).status, "FAILED");
});
test("Hermes retries a transient error before classification", async (t) => {
  const { logs, pending } = await autoScenario(t, (i) =>
    i === 1 ? Response.json({}, { status: 503 }) : undefined,
  );
  await pending;
  assert.deepEqual(
    logs.map((l) => l.httpStatus),
    [503, 200],
  );
});
test("Hermes does not repeat an authorization error", async (t) => {
  const { logs, pending } = await autoScenario(t, () =>
    Response.json({}, { status: 401 }),
  );
  await assert.rejects(pending);
  assert.equal(logs.length, 1);
});
test("Hermes fixes missing source evidence while keeping access issues internal", async (t) => {
  const { logs, pending } = await autoScenario(
    t,
    (i, v, prompt) => {
      if (i === 2) {
        assert.match(prompt, /Periksa ulang setiap ID/);
        v.sources_review = [
          {
            source_id: "file-1",
            status: "reviewed",
            summary: "Katalog produk.",
          },
        ];
        v.requirements = [
          {
            source_id: "file-1",
            quote: "Katalog produk",
            requirement: "Katalog",
          },
        ];
      }
    },
    {
      digest: "x",
      notes: ["Drive tidak tersedia"],
      sources: [
        {
          id: "file-1",
          name: "brief",
          text: "Katalog produk",
          images: [],
          notes: [],
        },
        {
          id: "file-2",
          name: "Drive",
          text: "",
          images: [],
          notes: [],
          driveIssue: "Mohon kirim ulang file.",
        },
      ],
    },
  );
  const draft = await pending;
  assert.deepEqual(
    logs.map((l) => l.status),
    ["RETRY", "REVIEW"],
  );
  assert.equal(
    draft.proposal.worker_analysis.client_clarifications,
    "Tidak ada pertanyaan tambahan.",
  );
  assert.ok(draft.reviewNotes.includes("Drive tidak tersedia"));
});

test("failed evidence correction preserves the valid proposal without requesting access", async (t) => {
  const { logs, pending } = await autoScenario(
    t,
    (i) => (i === 2 ? Response.json({}, { status: 403 }) : undefined),
    {
      digest: "x",
      notes: [],
      sources: [
        {
          id: "file-1",
          name: "brief",
          text: "Katalog produk",
          images: [],
          notes: [],
        },
      ],
    },
  );
  const result = await pending;
  assert.match(result.proposal.proposal, /katalog/);
  assert.equal(
    result.proposal.worker_analysis.client_clarifications,
    "Tidak ada pertanyaan tambahan.",
  );
  assert.ok(result.reviewNotes.some((x) => x.includes("dipertahankan")));
  assert.deepEqual(
    logs.map((l) => l.status),
    ["RETRY", "FAILED"],
  );
});
