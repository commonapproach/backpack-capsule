export interface Report {
  /** Heading for the printed report. Defaults to "Capsule for <organization>". */
  title?: string;
  organization: string;
  /** What was converted, in plain language. */
  mapped: string[];
  /** Content that has no place in the result (yet). */
  notCarried: string[];
  /** Things a person should look at before sharing the result. */
  warnings: string[];
  counts: { indicators: number; indicatorReports: number; financialYears: number; programs: number; outcomes: number };
}

/** Plain-text version of the report, for terminals and the web page. */
export function formatReport(report: Report): string {
  const lines: string[] = [report.title ?? `Capsule for ${report.organization}`];
  const block = (title: string, items: string[], mark: string) => {
    if (!items.length) return;
    lines.push("", title);
    for (const item of items) lines.push(`  ${mark} ${item}`);
  };
  block("Converted", report.mapped, "✔");
  block("Not carried over", report.notCarried, "–");
  block("Check before sharing", report.warnings, "!");
  return lines.join("\n");
}

/** Same ID style as Common Approach's sample capsules: lower-case letters and digits only. */
export function slug(text: string): string {
  return text
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

/**
 * The period a `year` stands for. With a fiscal year end of 06-30, 2024 means
 * 2023-07-01 to 2024-06-30 (US convention: a fiscal year is named for the year it ends in).
 */
export function reportingPeriod(
  year: number,
  fiscalYearEnd?: string,
): { startDate: string; endDate: string; isCalendar: boolean } {
  const m = /^(\d{1,2})-(\d{1,2})$/.exec(fiscalYearEnd ?? "");
  const month = m ? Number(m[1]) : 12;
  const day = m ? Number(m[2]) : 31;
  if (!m || month < 1 || month > 12 || day < 1 || day > 31 || (month === 12 && day === 31)) {
    return { startDate: `${year}-01-01`, endDate: `${year}-12-31`, isCalendar: true };
  }
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const lastOfMonth = (y: number) => new Date(Date.UTC(y, month, 0)).getUTCDate();
  // "02-28" means "end of February", including in leap years.
  const monthEnd = day >= new Date(Date.UTC(2001, month, 0)).getUTCDate();
  const end = new Date(Date.UTC(year, month - 1, monthEnd ? lastOfMonth(year) : day));
  const start = monthEnd
    ? new Date(Date.UTC(year - 1, month, 1))
    : new Date(Date.UTC(year - 1, month - 1, day + 1));
  return { startDate: iso(start), endDate: iso(end), isCalendar: false };
}

/** The date part of a date or a date and time, as written (never shifted to another time zone). */
export const datePart = (v: string | undefined): string | undefined => /^\d{4}-\d{2}-\d{2}/.exec(v ?? "")?.[0];

export function truncate(text: string, max = 140): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
