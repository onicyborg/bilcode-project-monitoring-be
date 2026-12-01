# Historical attachment analysis experiment

This standalone experiment reads project attachments and generates a proposed bid using Vikey. It is not imported by the scheduler, does not connect to the application database, and has no Bilcode bid submission capability. No production configuration or database migration is required.

Requirements: Node 24, Python 3 standard library, and Poppler's `pdftotext`. These dependencies are currently for local experimentation only; they have not been added to the production image.

Create a private manifest outside the repository:

```json
{
  "id": 680,
  "title": "Historical project",
  "description": "Original description",
  "deadline": "2026-12-03",
  "max_days": 2,
  "reference_files": [
    {"name": "Requirements.docx", "url": "https://cdn.bilcode.id/project-references/example.docx"}
  ],
  "expected_development": false,
  "expected_bid_terms": ["Proteus", "YouTube"]
}
```

`max_days` is an explicit historical test assumption, not permission to submit an expired project. Expected terms and reviewed classification are used only in evaluation, never sent to the model.

```bash
node scripts/attachment-analysis/experiment.mjs prepare /private/project.json /private/output
# Set VIKEY_API_KEY in the environment; never put it in the manifest.
node scripts/attachment-analysis/send.mjs /private/output/request.json /private/output/response.json
pnpm build
node scripts/attachment-analysis/experiment.mjs evaluate /private/project.json /private/output
node --test test/attachment-reader.test.mjs
```

Requests explicitly disable DeepSeek thinking for this extraction/proposal experiment and cap output at 5,000 tokens. Provider support must be verified by live tests; changing this script does not change production AI settings.

Outputs include source hashes, extracted text, request, raw response, parsed analysis, validated bid, and evaluation. They contain client information: keep them outside version control. The API key is not written to any output.

Limits: six attachments, 8 MiB per download, two image attachments, 100,000 characters per document, and 180,000 combined text characters. Downloads allow only HTTPS Bilcode CDN project-reference paths and reject redirects. The DOCX parser bounds ZIP decompression and main XML size and does not execute macros. PDF conversion has a process timeout and bounded output.

A failed or unsupported attachment prevents preparing the AI request. DOCX embedded images are counted but not analyzed; PDFs are text-only, and text extraction cannot establish that every page/diagram/formula was read. These cases carry a visual-review warning. OCR, spreadsheet support, document rendering, persistent caching and integration with draft invalidation remain future work.

The evaluator validates the existing bid schema, checks verbatim source quotes, requires evidence for every text document, compares the reviewed classification, and checks expected terms. These checks are necessary but do not prove correct interpretation: a human must review scope, deadlines, image counts, missing requirements and contradictions before any submission. Passing checks never authorizes an automatic bid.
