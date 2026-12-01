import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { evaluate } from "../scripts/attachment-analysis/experiment.mjs";

test("evaluation catches fabricated quotes and missing document coverage despite a valid bid", async () => {
  const dir = await mkdtemp(join(tmpdir(), "attachment-evaluation-"));
  try {
    const bid = {
      proposed_amount: 0,
      estimated_days: 1,
      proposal:
        "Proposal lengkap dengan batas pekerjaan yang perlu dikonfirmasi kepada klien.",
      worker_analysis: {
        features: ["Modul — Pengujian"],
        tech_stack: ["CUPL"],
        estimated_days: 1,
        technical_notes: "Notes",
        client_clarifications: "Questions",
        additional_notes: "Scope",
      },
    };
    const content = {
      is_system_development: false,
      uncertainties: [],
      bid,
      requirements: [
        { source_id: "attachment-1", quote: "Invented requirement" },
      ],
    };
    await writeFile(
      join(dir, "sources.json"),
      JSON.stringify([
        {
          id: "attachment-1",
          name: "a.docx",
          mode: "TEXT",
          text: "Video tutorial is required.",
        },
        {
          id: "attachment-2",
          name: "b.docx",
          mode: "TEXT",
          text: "Seven analyses are required.",
        },
      ]),
    );
    await writeFile(
      join(dir, "response.json"),
      JSON.stringify({
        status: 200,
        body: JSON.stringify({
          choices: [
            {
              finish_reason: "stop",
              message: { content: JSON.stringify(content) },
            },
          ],
        }),
      }),
    );
    const result = await evaluate(
      { id: 1, max_days: 1, expected_development: false },
      dir,
    );
    assert.equal(result.automatedChecksPassed, false);
    assert.equal(result.manualReviewRequired, true);
    assert.ok(result.checks.some((c) => c.name.includes("Quote") && !c.pass));
    assert.ok(result.checks.some((c) => c.name.includes("b.docx") && !c.pass));
    await writeFile(
      join(dir, "response.json"),
      JSON.stringify({
        status: 200,
        body: JSON.stringify({
          choices: [
            {
              finish_reason: "length",
              message: { content: JSON.stringify(content) },
            },
          ],
        }),
      }),
    );
    await assert.rejects(evaluate({ max_days: 1 }, dir), /Incomplete/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
