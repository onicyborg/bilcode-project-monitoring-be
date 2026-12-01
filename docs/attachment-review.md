# Attachment analysis and manual payload review

The normal project generator now reads `reference_files` before classifying and generating a bid. Without attachments, the existing single AI call remains unchanged. With attachments, the backend uses bounded local extraction plus vision inputs, source evidence checks, and a second model call to audit requirement coverage. One corrective generation is allowed when evidence/coverage is invalid. Remaining uncertainty, extraction limits, failed verification or unsupported files set `reviewRequired` and prevent auto-bidding.

## Document reader

- HTTPS references are limited to `cdn.bilcode.id/project-references/`; redirects, credentials in URLs, unsupported extensions, query strings and fragments are rejected.
- Maximum six files, 8 MiB each; two file readers run concurrently. Extraction has time, memory, CPU, output and ZIP expansion limits.
- DOCX extracts paragraphs/tables and up to six embedded images; Office equations and unsupported images trigger a review note.
- PDF extracts text from up to 40 pages and renders the first six pages for visual analysis. Sparse pages also receive OCR. PDFs above the page budget require review; visual content after page six is explicitly marked incomplete.
- Standalone JPEG/PNG images are resized for vision and OCR. Total model context is capped at eight images and 180,000 text characters. Exceeding these limits triggers review; no claim of full coverage is made.
- Images are converted to bounded JPEG by Pillow. OCR currently uses English language data; mixed/handwritten text may need manual verification.
- Extracted content is cached in PostgreSQL by SHA-256 plus extractor version. The cache expires after two days; downloads are repeated to detect same-URL content changes. Private extraction data is not logged or returned by the dashboard. Source excerpts and review findings are stored on the draft for the operator.

## Review/edit flow

`POST /api/bids/projects/:id/prepare` prepares/retries a draft without submitting. `PUT /api/bids/projects/:id/draft` accepts:

```json
{
  "version": "project SHA-256 from dashboard",
  "revision": 0,
  "reviewed": true,
  "payloadJson": "{...full bid payload...}"
}
```

Requires panel authentication, allowed Origin, current project version and draft revision. A valid JSON object alone is insufficient: the existing bid schema, text/array limits, integer duration within the remaining deadline, matching nested duration, amount zero, required fields and refusal of unknown fields are enforced. Invalid requests do not change the stored payload. Successful saves increment the revision, mark explicit operator review and disable auto-submit for that edited draft. Saving never calls Bilcode or regenerates AI.

The frontend editor preserves its initial snapshot while dashboard polling continues. Concurrent updates are rejected with 409. Checkbox review must be renewed after any text change. Edits cannot overwrite uncertain/submitting/confirmed applications. The project must still be available and un-applied. Actual submission requires the separate confirmation dialog and sends the latest saved payload unchanged, with its revision. Saved edits that exceed the remaining deadline require editing; they are never silently regenerated.

Source URL changes affect project version; downloaded content changes affect attachment digest. Saved review approval is reset when a fresh draft is generated. Attachment digest is checked again before posting a bid. If content changes or becomes unreadable after review, submission stops. Existing Bilcode unauthorized-session handling, one-time confirmation, duplicate protection, uncertain-response reconciliation and WhatsApp notifications remain in force.

## Deployment

Apply the new Prisma migration through the existing workflow before starting the image. Python 3, Pillow, Poppler and Tesseract are installed in the backend image; CI installs the same document tools for tests. No new environment secrets are needed. Frontend and backend must both be updated to use the editor endpoints and revision metadata. Only `main` is pushed by this task; deployment follows the user's manual merge to `development`.

## Limits

OCR and LLM audits can still misinterpret documents. Quotes and coverage audits are additional checks, not proof of correctness. The operator can explicitly accept unresolved review notes only by reviewing/saving the payload; this does not authorize automatic submission. Large/scanned/ambiguous documents remain usable through manual review. XLSX, archives, audio and video are unsupported and marked for review rather than silently ignored.
