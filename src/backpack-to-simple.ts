import {
  SIMPLE_FORMAT,
  SCHEME_US_EIN,
  X_FINANCIAL_INFORMATION,
  X_SCHEME,
  idFromName,
  toMeasure,
  type SimpleFile,
  type SimpleFinancialInformation,
  type SimpleIndicator,
  type SimpleOrganization,
  type SimpleOutcome,
  type SimpleProgram,
  type SimpleReport,
} from "./simple.js";
import { parseAmount, parseBackpack } from "./parse.js";
import { reportingPeriod, slug, truncate, type Report } from "./report.js";

export interface BackpackToSimpleOptions {
  /**
   * How a metric's `year` becomes a reporting period.
   * "fiscal" (default) uses `fiscal_year_end`; "calendar" is always Jan 1 – Dec 31.
   */
  yearBasis?: "fiscal" | "calendar";
  /** Keep revenue and expenses, as Common Form figures. Default true. */
  commonForm?: boolean;
}

export interface BackpackToSimpleJsonResult {
  file: SimpleFile;
  report: Report;
}

/**
 * Read the text of a Digital Backpack `organization.md` into simple JSON.
 * Uses fixed rules only: the YAML header, the Programs bullets, the metrics
 * block and the Financials bullets. Prose sections are listed in the report.
 */
export function backpackToSimple(markdown: string, options: BackpackToSimpleOptions = {}): BackpackToSimpleJsonResult {
  const bp = parseBackpack(markdown);
  const fm = bp.frontmatter;
  const mapped: string[] = [];
  const notCarried: string[] = [];
  const warnings: string[] = [];

  const name = str(fm.name);
  if (!name) throw new Error("The backpack has no `name` in its frontmatter; a CIDS Organization needs a legal name.");

  const org: SimpleOrganization = { legalName: name };
  mapped.push("name → Organization.hasLegalName");

  const mission = oneLine(bp.sections.get("mission"));
  if (mission) {
    org.purpose = mission;
    mapped.push("Mission → Organization.hasPurpose");
    for (const note of bp.draftingNotes.get("mission") ?? []) {
      warnings.push(`Mission was carried over, but the backpack has a drafting note on it: "${truncate(note)}"`);
    }
  }
  const website = str(fm.website);
  if (website) {
    org.webAddress = website;
    mapped.push("website → Organization.hasWebAddress");
  }
  const ein = str(fm.ein);
  if (ein) {
    org.organizationIDs = [{ identifier: ein, [X_SCHEME]: SCHEME_US_EIN }];
    mapped.push("ein → OrganizationID.hasIdentifier");
    warnings.push(
      "The EIN has no `issuedBy`: CIDS expects the issuer to be an Organization and there is no agreed IRI for the IRS yet.",
    );
  }

  // ---- Programs → Program, and "Outcomes tracked" → Outcome -----------------
  // Two names are the same program, outcome or metric when they match once
  // case, spaces and punctuation are set aside.
  const programs = new Map<string, SimpleProgram>();
  const outcomes = new Map<string, SimpleOutcome & { id: string }>();
  const outcomeIds = new Set<string>();
  const programLabelsLeft = new Set<string>();
  for (const p of bp.programs) {
    const programKey = slug(p.name);
    if (programs.has(programKey)) {
      warnings.push(`Program "${p.name}" appears twice; kept the first.`);
      continue;
    }
    const program: SimpleProgram = { name: p.name };
    if (p.description) program.description = p.description;
    const tracked: string[] = [];
    for (const outcomeName of p.outcomesTracked) {
      const outcomeKey = slug(outcomeName);
      // The same outcome under two programs is one Outcome, linked from both.
      let outcome = outcomes.get(outcomeKey);
      if (!outcome) {
        outcome = { id: uniqueId(idFromName(outcomeName) || "outcome", outcomeIds), name: outcomeName };
        outcomes.set(outcomeKey, outcome);
      }
      if (!tracked.includes(outcome.id)) tracked.push(outcome.id);
    }
    if (tracked.length) program.outcomes = tracked;
    for (const [label] of p.other) programLabelsLeft.add(label);
    programs.set(programKey, program);
  }
  if (programs.size) {
    org.programs = [...programs.values()];
    mapped.push(`Programs → ${programs.size} Program(s), linked from the Organization`);
  }
  if (outcomes.size) {
    org.outcomes = [...outcomes.values()];
    mapped.push(`Outcomes tracked → ${outcomes.size} Outcome(s), each linked from its Program`);
    warnings.push(
      `Each item under "Outcomes tracked" became an Outcome, named as the backpack names it (${truncate(
        [...outcomes.values()].map((o) => String(o.name)).join("; "),
      )}). Check that the list was split in the right places.`,
    );
  }

  // ---- Metrics → Indicator + IndicatorReport -------------------------------
  const yearBasis = options.yearBasis ?? "fiscal";
  const fiscalYearEnd = str(fm.fiscal_year_end);
  const indicators = new Map<string, Omit<SimpleIndicator, "reports"> & { reports: SimpleReport[] }>();
  const periodsSeen = new Set<string>();
  let reportCount = 0;

  for (const m of bp.metrics) {
    const indicatorKey = slug(m.metric);
    let indicator = indicators.get(indicatorKey);
    if (!indicator) {
      // The first entry for a metric gives its description and unit.
      const fields: SimpleIndicator = { name: m.metric };
      if (m.methodology_note) fields.description = m.methodology_note;
      if (m.unit) fields.unit = m.unit;
      indicator = { ...fields, reports: [] };
      indicators.set(indicatorKey, indicator);
      if (!m.unit) warnings.push(noUnitWarning(m.metric));
    }

    const value = measure(m.value);
    if (value === undefined) {
      warnings.push(`Metric "${m.metric}": value ${JSON.stringify(m.value)} is not a number, so no report was written.`);
      continue;
    }
    if (!m.year) {
      warnings.push(`Metric "${m.metric}" has no year, so no dated report was written (Indicator only).`);
      continue;
    }
    const period = reportingPeriod(m.year, yearBasis === "fiscal" ? fiscalYearEnd : undefined);
    const label = period.isCalendar ? String(m.year) : `FY${m.year}`;
    periodsSeen.add(`${label} = ${period.startDate} to ${period.endDate}`);

    if (indicator.reports.some((r) => r.start === period.startDate && r.end === period.endDate)) {
      warnings.push(`Metric "${m.metric}" appears twice for ${label}; kept the first value.`);
      continue;
    }
    indicator.reports.push({
      name: `${name} - ${label} - ${m.metric}`,
      value,
      // Plain dates: `start` and `end` include both days.
      start: period.startDate,
      end: period.endDate,
    });
    reportCount++;
  }

  if (indicators.size) {
    org.indicators = [...indicators.values()].map((indicator) => {
      const { reports, ...rest } = indicator;
      return reports.length ? indicator : rest;
    });
    mapped.push(`${bp.metrics.length} metric(s) → ${indicators.size} Indicator(s) + ${reportCount} IndicatorReport(s)`);
    for (const p of periodsSeen) mapped.push(`reporting period ${p}`);
    if (yearBasis === "fiscal" && !fiscalYearEnd) {
      warnings.push("No `fiscal_year_end` in the backpack, so metric years were read as calendar years.");
    }
  } else {
    warnings.push("No metrics found, so the capsule has an Organization but no Indicators.");
  }

  // ---- Financials → Common Form, kept in an x- field ------------------------
  let financialYears = 0;
  const fin = bp.financials;
  const revenue = parseAmount(fin.revenue);
  const expenses = parseAmount(fin.expenses);
  const hasFinancials = Boolean(fin.revenue || fin.expenses);

  if (hasFinancials && options.commonForm === false) {
    notCarried.push("Financials (Common Form output is switched off)");
  } else if (hasFinancials) {
    if (fin.revenue && !revenue) warnings.push(`Could not read a dollar amount from Revenue: "${truncate(fin.revenue)}".`);
    if (fin.expenses && !expenses) warnings.push(`Could not read a dollar amount from Expenses: "${truncate(fin.expenses)}".`);
    if (!fin.fiscalYear) {
      warnings.push("Financials have no fiscal year, so they were not written.");
      notCarried.push("Financials (no fiscal year)");
    } else if (revenue || expenses) {
      const period = reportingPeriod(fin.fiscalYear, fiscalYearEnd);
      const figures: Record<string, unknown> = {};
      if (revenue) figures.totalRevenues = toMeasure(revenue.value);
      if (expenses) figures.totalExpenses = toMeasure(expenses.value);
      const year: SimpleFinancialInformation = { year: period.endDate, financialIndicators: figures };
      org[X_FINANCIAL_INFORMATION] = [year];
      financialYears = 1;
      mapped.push(
        `Financials FY${fin.fiscalYear} → Common Form FinancialInformation (${[
          revenue && `revenue ${revenue.value}`,
          expenses && `expenses ${expenses.value}`,
        ]
          .filter(Boolean)
          .join(", ")})`,
      );
      if (revenue?.rounded || expenses?.rounded) {
        const examples = [revenue?.rounded && fin.revenue, expenses?.rounded && fin.expenses]
          .filter((t): t is string => Boolean(t))
          .map((t) => t.split(/\s/)[0]);
        warnings.push(
          `The backpack gives rounded financial figures (${examples.join(", ")}), so the capsule holds the rounded amounts.`,
        );
      }
      warnings.push("The Common Form (cfo) part cannot be validated: Common Approach has not published validation rules for it.");
    }
  }
  if (fin.netAssets) notCarried.push("Net assets (Common Form has total assets and total liabilities, not net assets)");

  // ---- Everything else is listed, not silently dropped ---------------------
  if (fm.hq) notCarried.push("hq (a CIDS Address needs a street address and postal code; the backpack has city, state and country only)");
  for (const key of ["ntee_code", "tax_status", "tax_exempt_since", "size_tier"]) {
    if (fm[key] != null) notCarried.push(`${key} (not converted yet)`);
  }
  if (programLabelsLeft.size) {
    notCarried.push(`Programs: ${[...programLabelsLeft].join(", ")} (not converted yet)`);
  }
  if (bp.programsOtherText.length) {
    notCarried.push(
      `Programs: text that is not a \`### name\` entry or a \`**Label**: value\` bullet ("${truncate(bp.programsOtherText.join(" "), 80)}")`,
    );
  }
  const prose: Array<[string, string]> = [
    ["theory of change", "Theory of change"],
    ["governance", "Governance"],
    ["data posture", "Data posture"],
    ["contact", "Contact"],
    ["what we're looking for", "What we're looking for"],
  ];
  for (const [key, label] of prose) {
    if (hasContent(bp.sections.get(key))) notCarried.push(label);
  }
  if (bp.suggestedMetrics.length) {
    warnings.push(
      `The backpack suggests ${bp.suggestedMetrics.length} more metric(s) with no data yet: ${bp.suggestedMetrics.join("; ")}.`,
    );
  }

  return {
    file: { format: SIMPLE_FORMAT, organizations: [org] },
    report: {
      organization: name,
      mapped,
      notCarried,
      warnings,
      counts: {
        indicators: indicators.size,
        indicatorReports: reportCount,
        financialYears,
        programs: programs.size,
        outcomes: outcomes.size,
      },
    },
  };
}

/** The warning for a metric with no unit. A writer that fills the unit in says so in its place. */
export const noUnitWarning = (metric: string): string => `Metric "${metric}" has no unit.`;

// ---- helpers ---------------------------------------------------------------

/** A metric value as a measure: a number, or the digits as text when a number cannot hold them exactly. */
function measure(value: unknown): number | string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && /^-?\d[\d,]*(\.\d+)?$/.test(value.trim())) return toMeasure(value.trim().replace(/,/g, ""));
  return undefined;
}

function uniqueId(base: string, taken: Set<string>): string {
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  taken.add(id);
  return id;
}

function str(value: unknown): string | undefined {
  if (value == null) return undefined;
  const s = String(value).trim();
  return s || undefined;
}

function oneLine(text: string | undefined): string | undefined {
  const s = (text ?? "").replace(/\s+/g, " ").trim();
  return s || undefined;
}

/** True when a section still has real text after comments and empty bullets are removed. */
function hasContent(text: string | undefined): boolean {
  if (!text) return false;
  return text
    .split(/\r?\n/)
    .some((line) => line.replace(/^[-*#\s]*/, "").replace(/\*\*[^*]+\*\*\s*:?/g, "").trim().length > 0);
}
