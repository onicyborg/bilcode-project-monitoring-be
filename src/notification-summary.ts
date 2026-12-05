import { isRecord } from "./upstream";
import { logText } from "./bid-generation-log";

export const summaryText = (value: unknown, limit = 300) =>
  typeof value === "string"
    ? value
        .replace(/[\r\n\t`*_~]/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, limit)
    : "";

export function summaryPoints(value: unknown, count = 3, length = 170) {
  return Array.isArray(value)
    ? value
        .filter(
          (point): point is string =>
            typeof point === "string" && !/[{}`]/.test(point),
        )
        .map((point) => summaryText(point, length))
        .filter(Boolean)
        .slice(0, count)
    : [];
}

function projectLink(id: unknown) {
  if (!Number.isSafeInteger(id)) return "";
  const origin = (process.env.APP_ORIGIN || "http://localhost:3100").split(
    ",",
  )[0];
  return origin + "/bids?project=" + id;
}

export function projectNotificationAnalysis(value: unknown) {
  const analysis = isRecord(value) ? value : {};
  return {
    overview: summaryText(analysis.overview, 420),
    tasks: summaryPoints(analysis.tasks, 5, 200),
    deliverables: summaryText(analysis.deliverables, 300),
    reference_findings: summaryText(analysis.reference_findings, 300),
    clarifications: summaryText(analysis.clarifications, 330),
  };
}

export function projectSummary(
  project: unknown,
  draft?: {
    state: string;
    analysis: unknown;
    proposalPayload: unknown;
    lastError: string | null;
  } | null,
) {
  if (!isRecord(project))
    return "Proyek Bilcode baru tersedia di panel monitoring.";
  const title = summaryText(project.title, 160) || "Proyek tanpa judul";
  const description = summaryText(project.description, 350);
  const analysis =
    draft?.state === "READY" && isRecord(draft.analysis) ? draft.analysis : {};
  const detail = projectNotificationAnalysis(analysis.notification_analysis);
  const proposal =
    draft?.state === "READY" && isRecord(draft.proposalPayload)
      ? draft.proposalPayload
      : {};
  const worker = isRecord(proposal.worker_analysis)
    ? proposal.worker_analysis
    : {};
  const tasks = detail.tasks.length
    ? detail.tasks
    : summaryPoints(worker.features, 5, 200);
  const legacyPoints = summaryPoints(analysis.notification_summary);
  const points = tasks.length ? tasks : legacyPoints;
  const clarifications =
    detail.clarifications || summaryText(worker.client_clarifications, 330);
  const sections = [
    detail.overview ||
      (!legacyPoints.length && description && "Kebutuhan: " + description),
    points.length &&
      ["Tugas utama", ...points.map((point) => "• " + point)].join("\n"),
    detail.deliverables && "Hasil yang diminta: " + detail.deliverables,
    detail.reference_findings &&
      "Temuan lampiran: " + detail.reference_findings,
    clarifications && "Perlu dikonfirmasi: " + clarifications,
    draft?.state === "FAILED" &&
      "Analisis belum siap: " +
        (summaryText(draft.lastError, 240) ||
          "Draft gagal dibuat. Lihat riwayat di panel."),
  ];
  return logText(
    [
      "Proyek Bilcode baru",
      title,
      project.deadline ? "Deadline " + summaryText(project.deadline, 30) : "",
      ...sections.filter(Boolean).map((section) => "\n" + section),
      projectLink(project.id),
    ]
      .filter(Boolean)
      .join("\n"),
    3500,
  );
}

const bidStatuses: Record<string, string> = {
  applied: "menunggu keputusan",
  pending: "menunggu keputusan",
  selected: "diterima",
  accepted: "diterima",
  rejected: "ditolak",
  withdrawn: "ditarik",
  cancelled: "dibatalkan",
  expired: "kedaluwarsa",
  CONFIRMED: "tercatat di Bilcode",
  FAILED: "gagal dikirim",
  UNKNOWN: "hasil pengiriman belum pasti",
  GENERATING: "menyiapkan draft",
  SUBMITTING: "sedang dikirim",
};

export function bidSummary(
  heading: string,
  value: {
    title?: unknown;
    status?: unknown;
    previous_status?: unknown;
    project_id?: unknown;
    message?: unknown;
    action?: unknown;
    [key: string]: unknown;
  },
) {
  const title = summaryText(value.title, 160) || `Proyek #${value.project_id}`;
  const status = summaryText(value.status, 60);
  const previous = summaryText(value.previous_status, 60);
  return [
    heading,
    title,
    `Status: ${previous ? (bidStatuses[previous] || previous) + " → " : ""}${bidStatuses[status] || status || "belum diketahui"}`,
    summaryText(value.message, 180),
    summaryText(value.action, 160),
    projectLink(value.project_id),
  ]
    .filter(Boolean)
    .join("\n");
}

export function plainParts(parts: unknown): parts is string[] {
  return (
    Array.isArray(parts) &&
    parts.length > 0 &&
    parts.every((part) => typeof part === "string" && !part.includes("```"))
  );
}
