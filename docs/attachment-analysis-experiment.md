# Historical attachment analysis evaluation

Tested locally on 1 December 2026 using Vikey model `deepseek/deepseek-v4.1-flash-1017`. No BidDraft, BidApplication, session state, scheduler configuration, or live source files were changed. Requests made from the VPS used its configured AI key only; they did not invoke any Bilcode submission endpoint.

## Implementation

Standalone scripts in `scripts/attachment-analysis/` download allowlisted Bilcode CDN references, extract PDF/DOCX text, attach standalone PNG/JPEG images, request a requirements analysis plus bid, then validate the result. Each source has an ID, SHA-256, extraction mode and visual-review warning. The evaluator uses the existing bid validator and independently checks literal source quotations, text-document coverage, expected bid terms and classification. Evaluation expectations are not included in the model prompt.

The experiment deliberately remains disconnected from the production generator. Python 3 and Poppler are local dependencies; the production Docker image was not changed. There are no automatic retries or bid submission commands in this implementation.

## Historical cases

| Case | Sources | Reviewed expectations |
| --- | --- | --- |
| 680, digital circuit | Two DOCX documents and a reference JPEG | SPLD/Proteus/WinCUPL, all input combinations, seven analyses, mandatory report format and YouTube tutorial; distinguish seven-segment job-sheet example from three-input LED/buzzer photo; clarify physical hardware |
| 677, final report | Four PDFs and two DOCX documents | Excel/MATLAB Perceptron and Backpropagation report structure, screenshots and interpretation, conclusions and files/data appendices; distinguish SOTA assignment from experiment report and avoid copying example results |

Historical `max_days` values were fixed test assumptions (2 and 6), not live deadline checks or permission to submit either project. Project descriptions were reconstructed from the recorded descriptions; attachments came from the recorded source URLs.

## Live API results

Initial runs with default thinking did not yield usable output: case 680 timed out after 120 seconds, and case 677 returned `finish_reason=length` after about 117 seconds. The provider explicitly reported that the 7,000-token budget was consumed by reasoning before an answer was produced.

With `thinking: {type: "disabled"}` and `max_tokens: 5000`:

| Case | Initial result | Review and follow-up result |
| --- | --- | --- |
| 680 | HTTP 200, 20.636 s, valid bid schema and all automatic checks passed | Manual review found unnecessary uncertainty about the explicitly stated seven analyses and weak wording about testing every input combination. A source-grounded correction request produced complete output in 20.718 s. All automatic checks passed. |
| 677 | HTTP 200, 15.097 s, valid bid schema; one non-verbatim quote was rejected | A correction request required shorter literal quotations. Complete output in 15.125 s; all automatic checks passed. |

The prompt was updated with these lessons: short continuous quotes, no invented visual absence, no unnecessary questions about explicit requirements, all input combinations, JEDEC artifact delivery, and confirmation of hardware scope. Follow-up results above include human review feedback and are not evidence that a single production request will always be correct. The revised first-turn prompt has not yet been evaluated on an independent historical case.

## Content review

Case 680 correctly identified three connected logic inputs, five LEDs and a buzzer, rather than the earlier erroneous four-input claim. The proposal includes report formatting, cover and chapters, YouTube tutorial, Boolean optimization, functional simulation, fitting, timing limitations, and JEDEC output. Pin mapping and final output design remain unresolved because the photo and job sheet differ. The simulator/physical-device distinction remains a client clarification. Detailed technical wording such as fitting versus loading a simulation model still merits an electronics review; the result is a draft, not an engineering design proven by simulation.

Case 677 distinguishes two different task scopes: the Word report for Excel/MATLAB experiments, and the SOTA literature assignment. It preserves the four-part report structure and screenshot explanations; it does not present example accuracy/MSE values as new experimental results. It asks whether the Excel workbook, MATLAB scripts, data, initial weights and screenshots actually exist. These files are mentioned in the description but were not among the six downloaded attachments. Scope clarification is therefore appropriate.

## Limits and release decision

- DOCX embedded figures are counted, not read; PDFs use text extraction only. Equations, scanned pages and diagrams may be incomplete even if ordinary text is available. Outputs carry `visualReviewRequired` and always `manualReviewRequired`.
- Source quotation and keyword checks cannot establish complete requirements coverage or semantic correctness. An authentic quote can still be interpreted incorrectly.
- ZIP/parser and download limits reduce resource risk but are not a full document-processing sandbox. Production deployment should use a resource-limited worker and explicit attachment coverage states.
- Conflicting assignments, unsupported formats and unreadable sources must block automatic submission until resolved. This experiment has no submission path.
- Before production integration: add attachment content/version cache invalidation, persistent evidence and review status, bounded visual extraction/OCR, consistent human writing style, monitoring cancellation, and tests against additional independently reviewed projects. Do not use live historical deadlines to submit test bids.

Verification: the existing backend regression suite plus five new extraction/evaluation tests passed (61 tests total). New tests cover untrusted targets, redirect settings, streaming size caps, DOCX paragraph/table extraction, decompression bounds, corrupt/unsupported files, forged quotes, missing source coverage, and truncated AI output. Credentials and client documents/results were kept out of version control.

Private run artifacts are under `../var/attachment-analysis/`: per-case source text/hashes, request, raw response, parsed analysis, bid, and evaluation. Requests contain client document content but no API key.
