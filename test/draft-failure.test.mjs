import { test } from "node:test";
import assert from "node:assert/strict";
import { draftFailure } from "../dist/draft-failure.js";
import { UpstreamError } from "../dist/upstream.js";
import { bidDeadlineStatus, maximumDays } from "../dist/bids.js";

test("deadline status changes at 24 hours and at midnight in WIB", () => {
  const payload = { deadline: "2026-12-05" };
  const midnight = Date.parse("2026-12-06T00:00:00+07:00");
  assert.equal(bidDeadlineStatus(payload, midnight - 86400000), "ELIGIBLE");
  assert.equal(
    bidDeadlineStatus(payload, midnight - 86400000 + 1),
    "MANUAL_ONLY",
  );
  assert.equal(bidDeadlineStatus(payload, midnight - 1), "MANUAL_ONLY");
  assert.equal(bidDeadlineStatus(payload, midnight), "EXPIRED");
  assert.equal(maximumDays(payload, midnight - 1), 1);
  assert.equal(maximumDays(payload, midnight + 1), 1);
  assert.equal(bidDeadlineStatus({ deadline: "2026-02-30" }), "UNKNOWN");
  assert.equal(maximumDays({}), 1);
});
test("draft failures distinguish causes without exposing raw errors", () => {
  const cases = [
    [
      new Error("Waktu pengerjaan tersisa kurang dari satu hari."),
      "DEADLINE_TOO_CLOSE",
    ],
    [
      new Error(
        "Deadline proyek belum jelas; pengajuan otomatis tidak tersedia.",
      ),
      "DEADLINE_INVALID",
    ],
    [new DOMException("secret", "TimeoutError"), "AI_TIMEOUT"],
    [new DOMException("secret", "AbortError"), "DRAFT_CANCELLED"],
    [new SyntaxError("secret"), "AI_OUTPUT_INVALID"],
    [new Error("Invalid AI duration"), "AI_OUTPUT_INVALID"],
    [new Error("Invalid AI classification"), "AI_OUTPUT_INVALID"],
    [new TypeError("fetch failed"), "AI_CONNECTION_FAILED"],
    [new Error("AI key missing"), "AI_NOT_CONFIGURED"],
    [
      new UpstreamError("secret", false, 401, "AI_REQUEST_FAILED"),
      "AI_AUTH_FAILED",
    ],
    [
      new UpstreamError("secret", false, 429, "AI_REQUEST_FAILED"),
      "AI_RATE_LIMITED",
    ],
    [
      new UpstreamError("secret", false, 503, "AI_REQUEST_FAILED"),
      "AI_REQUEST_FAILED",
    ],
    [new Error("secret"), "DRAFT_FAILED"],
  ];
  for (const [error, code] of cases) {
    const result = draftFailure(error);
    assert.ok(result.startsWith(`[${code}]`), result);
    assert.ok(!result.includes("secret"));
  }
  assert.match(draftFailure(new Error("secret"), true), /DRAFT_CANCELLED/);
});

test("prepare persists safe failure guidance and discovery does not retry a failed draft", async () => {
  const { Bids } = await import("../dist/bids.js");
  let draft;
  let calls = 0;
  const db = {
    bidProject: {
      findUniqueOrThrow: async () => ({ projectId: 1, payload: { id: 1 } }),
    },
    bidDraft: {
      findUnique: async () => draft,
      upsert: async ({ create }) => {
        draft = { ...create };
        return draft;
      },
      update: async ({ data }) => {
        Object.assign(draft, data);
        return draft;
      },
    },
  };
  const bids = new Bids(db, {}, {});
  bids.generate = async () => {
    calls++;
    throw new DOMException("private provider response", "TimeoutError");
  };
  const signal = new AbortController().signal;
  await assert.rejects(bids.prepare(1, signal));
  assert.equal(draft.state, "FAILED");
  assert.match(draft.lastError, /AI_TIMEOUT/);
  assert.ok(!draft.lastError.includes("private provider response"));
  await bids.prepare(1, signal);
  assert.equal(calls, 1);
});
