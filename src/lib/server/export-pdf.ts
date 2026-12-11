import { eq, and, gte, lt, desc } from "drizzle-orm";
import { db } from "$lib/server/db";
import { doseLogs, medications, type DoseLogStatus } from "$lib/server/db/schema";
import { formatUserDate, formatUserTime, type DateFormat, type TimeFormat } from "$lib/utils/time";
import { formatDosage } from "$lib/utils/dosage";
import { getDoseStatusBreakdown } from "$lib/server/analytics";

const MEDICAL_DISCLAIMER =
  "MedTracker is a personal tracking tool. It does not provide medical advice, dosage recommendations, diagnosis, or emergency guidance. Always follow advice from a qualified healthcare professional.";

/**
 * The last instant inside a half-open range ending at `to`.
 *
 * `to` is the exclusive start of the day after the one requested, so rendering
 * it directly as a label names a day whose rows the query deliberately
 * excludes — a clinician-facing report that claimed to cover 1 Apr to 1 May
 * when it covered 1 Apr to 30 Apr.
 */
function lastIncludedInstant(to: Date): Date {
  return new Date(to.getTime() - 1);
}

function formatDateInTz(date: Date, timezone: string, dateFormat: DateFormat): string {
  return formatUserDate(date, timezone, dateFormat, { weekday: true, year: true });
}

/**
 * Marker for a dose that was not taken.
 *
 * Written as an exhaustive switch rather than `status === "skipped" ? ...`
 * so that adding a fourth `DoseLogStatus` is a compile error here. The
 * previous ternary only handled `skipped`, which meant `missed` fell
 * through to the empty string and rendered identically to a dose that was
 * actually taken — in a report a user hands to a clinician.
 */
function statusLabelFor(status: DoseLogStatus): string {
  switch (status) {
    case "taken":
      return "";
    case "skipped":
      return " [SKIPPED]";
    case "missed":
      return " [MISSED]";
    default: {
      // Unreachable for the current union. If a newer schema writes a
      // status this build doesn't know, surface it verbatim rather than
      // let it render as taken — silence is the failure mode this
      // function exists to prevent.
      const unknown: never = status;
      return ` [${String(unknown).toUpperCase()}]`;
    }
  }
}

export type DoseLogLine = {
  takenAt: Date;
  quantity: number;
  status: DoseLogStatus;
  medName: string;
  dosageAmount: string;
  dosageUnit: string;
};

/**
 * One line of the PDF's dose log. Pure and exported so the formatting can
 * be unit-tested — the PDF itself is a binary blob, which is why this
 * logic went unverified long enough for the status bug to survive. Same
 * split as `escapeCsvCell` in csv-cell.ts.
 */
export function formatDoseLogLine(
  dose: DoseLogLine,
  timezone: string,
  timeFormat: TimeFormat,
  dateFormat: DateFormat = "DD/MM/YYYY",
): string {
  const at = new Date(dose.takenAt);
  const date = formatDateInTz(at, timezone, dateFormat);
  const time = formatUserTime(at, timezone, timeFormat);
  // Quantity is only meaningful for a dose that was actually taken.
  // "x2" against a missed dose asserts two doses were consumed when none
  // were; TimelineEntry.svelte suppresses it for the same reason.
  const quantity = dose.status === "taken" ? ` x${dose.quantity}` : "";

  return `${date} ${time}${statusLabelFor(dose.status)}  ${dose.medName} ${formatDosage(dose.dosageAmount, dose.dosageUnit)}${quantity}`;
}

export async function generateReport(
  userId: string,
  timezone: string,
  from: Date,
  to: Date,
  userName: string = "",
  timeFormat: TimeFormat = "12h",
  dateFormat: DateFormat = "DD/MM/YYYY",
): Promise<Buffer> {
  const { default: PDFDocument } = await import("pdfkit");

  const [doses, medSummary, breakdown] = await Promise.all([
    db
      .select({
        takenAt: doseLogs.takenAt,
        quantity: doseLogs.quantity,
        sideEffects: doseLogs.sideEffects,
        status: doseLogs.status,
        medName: medications.name,
        dosageAmount: medications.dosageAmount,
        dosageUnit: medications.dosageUnit,
      })
      .from(doseLogs)
      .innerJoin(medications, eq(doseLogs.medicationId, medications.id))
      .where(
        and(eq(doseLogs.userId, userId), gte(doseLogs.takenAt, from), lt(doseLogs.takenAt, to)),
      )
      .orderBy(desc(doseLogs.takenAt)),
    db
      .select({
        name: medications.name,
        dosageAmount: medications.dosageAmount,
        dosageUnit: medications.dosageUnit,
        scheduleType: medications.scheduleType,
        isArchived: medications.isArchived,
      })
      .from(medications)
      .where(eq(medications.userId, userId)),
    // The same half-open `[from, to)` the table above is queried with:
    // `doseLogScope` bounds with `lt`, so this summary counts exactly the rows
    // the table lists. A dose precisely on the bound is in neither, which CSV
    // import makes reachable (it stores a `00:00` row at local midnight,
    // millisecond zero).
    getDoseStatusBreakdown(userId, 0, timezone, { from, to }),
  ]);

  // Side-effect frequency aggregate
  const sideEffectCounts = new Map<string, number>();
  for (const d of doses) {
    if (!d.sideEffects) continue;
    for (const e of d.sideEffects) {
      sideEffectCounts.set(e.name, (sideEffectCounts.get(e.name) ?? 0) + 1);
    }
  }

  return new Promise((resolve) => {
    const doc = new PDFDocument({ margin: 50 });
    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));

    // Header
    doc.fontSize(20).fillColor("#0a93cf").text("MedTracker Report", {
      align: "center",
    });
    doc.fillColor("#000000");
    doc.moveDown(0.3);

    if (userName) {
      doc.fontSize(11).text(userName, { align: "center" });
    }
    doc
      .fontSize(11)
      .text(
        `${formatDateInTz(from, timezone, dateFormat)} — ${formatDateInTz(lastIncludedInstant(to), timezone, dateFormat)}`,
        { align: "center" },
      );
    doc.fontSize(9).fillColor("#666666").text(`Timezone: ${timezone}`, {
      align: "center",
    });
    doc.fillColor("#000000");
    doc.moveDown(1.5);

    // Adherence summary
    doc.fontSize(14).text("Adherence summary");
    doc.moveDown(0.5);
    doc
      .fontSize(10)
      .text(`Taken events: ${breakdown.takenEvents}`)
      .text(`Taken quantity: ${breakdown.takenQuantity}`)
      .text(`Skipped events: ${breakdown.skippedEvents}`)
      .text(`Missed events: ${breakdown.missedEvents}`)
      .text(`Expected events: ${breakdown.expectedTotal}`)
      // A percentage needs something to be a percentage of. With nothing
      // expected (as-needed medications only, or a range of just today,
      // which has expected nothing yet) "0%" read as a failing score.
      // The wording is about what was EXPECTED in the days counted, not about
      // the schedule: a report of just today has scheduled doses and still
      // expects none, because an unfinished day is not counted.
      .text(
        breakdown.expectedTotal > 0
          ? `Adherence: ${breakdown.adherencePercent}%`
          : "Adherence: not applicable (no doses expected in the days counted)",
      );
    if (breakdown.overusePercent > 0) {
      doc.text(`Overuse: ${breakdown.overusePercent}%`);
    }
    doc.moveDown(1);

    // Medication summary
    doc.fontSize(14).text("Medications");
    doc.moveDown(0.5);
    if (medSummary.length === 0) {
      doc.fontSize(10).text("No medications on record.");
    } else {
      for (const m of medSummary) {
        const archived = m.isArchived ? " (archived)" : "";
        doc
          .fontSize(10)
          .text(
            `• ${m.name} — ${formatDosage(m.dosageAmount, m.dosageUnit)}, ${m.scheduleType}${archived}`,
          );
      }
    }
    doc.moveDown(1);

    // Dose log
    doc.fontSize(14).text("Dose log");
    doc.moveDown(0.5);
    if (doses.length === 0) {
      doc.fontSize(10).text("No doses recorded in this range.");
    } else {
      for (const dose of doses) {
        doc.fontSize(10).text(formatDoseLogLine(dose, timezone, timeFormat, dateFormat));
        if (dose.sideEffects?.length) {
          doc
            .fontSize(8)
            .fillColor("#888888")
            .text(
              `  Side effects: ${dose.sideEffects.map((e) => `${e.name} (${e.severity})`).join(", ")}`,
            )
            .fillColor("#000000");
        }
      }
    }
    doc.moveDown(1);

    // Side-effect frequency
    if (sideEffectCounts.size > 0) {
      doc.fontSize(14).text("Side-effect frequency");
      doc.moveDown(0.5);
      const sorted = [...sideEffectCounts.entries()].sort((a, b) => b[1] - a[1]);
      for (const [name, count] of sorted) {
        doc.fontSize(10).text(`• ${name}: ${count}`);
      }
      doc.moveDown(1);
    }

    // Footer: generated-at + disclaimer
    doc
      .fontSize(8)
      .fillColor("#666666")
      .text(
        `Generated ${formatDateInTz(new Date(), timezone, dateFormat)} ${formatUserTime(new Date(), timezone, timeFormat)}`,
        { align: "center" },
      );
    doc.moveDown(0.5);
    doc.fontSize(7).text(MEDICAL_DISCLAIMER, { align: "center" });
    doc.fillColor("#000000");

    doc.end();
  });
}
