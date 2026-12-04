import { isRecord } from "./upstream";

export const summaryText = (value: unknown, limit = 300) =>
  typeof value === "string"
    ? value
        .replace(/[\r\n\t`*_~]/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, limit)
    : "";

export function summaryPoints(value: unknown) {
  return Array.isArray(value)
    ? value
        .filter(
          (point): point is string =>
            typeof point === "string" && !/[{}`]/.test(point),
        )
        .map((point) => summaryText(point, 170))
        .filter(Boolean)
        .slice(0, 3)
    : [];
}

function projectLink(id: unknown) {
  if (!Number.isSafeInteger(id)) return "";
  const origin = (process.env.APP_ORIGIN || "http://localhost:3100").split(
    ",",
  )[0];
  return origin + "/bids?project=" + id;
}

export function projectSummary(project: unknown, summary?: unknown) {
  if (!isRecord(project))
    return "Proyek Bilcode baru tersedia di panel monitoring.";
  const title = summaryText(project.title, 160) || "Proyek tanpa judul";
  const points = summaryPoints(summary);
  const description = summaryText(project.description, 280);
  return [
    "Proyek Bilcode baru",
    title,
    project.deadline ? "Deadline " + summaryText(project.deadline, 30) : "",
    ...(points.length
      ? points.map((point) => "• " + point)
      : description
        ? ["Kebutuhan: " + description]
        : []),
    projectLink(project.id),
  ]
    .filter(Boolean)
    .join("\n");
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
