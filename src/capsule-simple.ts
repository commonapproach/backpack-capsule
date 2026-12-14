import { einOf, fallbackBase } from "./convert.js";
import { jsonLdToSimple, shortKey } from "./jsonld-to-simple.js";
import {
  COMMON_FORM_NOTE,
  X_FINANCIAL_INFORMATION,
  X_FROM_REPORT,
  countItems,
  firstText,
  isItem,
  listOf,
  readSimpleJson,
  walk,
  type SimpleFile,
  type SimpleProblem,
} from "./simple.js";
import { simpleToJsonLd, type Capsule, type SimpleToJsonLdOptions } from "./simple-to-jsonld.js";
import type { Report } from "./report.js";

/**
 * This module converts a capsule between its two forms:
 *
 * - JSON-LD (linked data: an @id and @type for every object), which is what
 *   "capsule" means everywhere else in this package, and
 * - simple JSON (plain JSON, format "cids-simple/0.1").
 */

export interface CapsuleToSimpleJsonResult {
  simple: SimpleFile;
  report: Report;
}

export interface SimpleJsonToCapsuleOptions {
  /** Base IRI for every minted @id. Defaults to each organization's web address. */
  base?: string;
  /** "array" (default): a list of objects. "graph": one @context plus @graph. */
  format?: SimpleToJsonLdOptions["format"];
}

export interface SimpleJsonToCapsuleResult {
  capsule: Capsule;
  report: Report;
}

/**
 * Write a capsule (JSON-LD) as simple JSON.
 *
 * Simple JSON has no @id, @type or @context, writes each link once, and
 * holds a number as a number. Objects of a class this converter's key table
 * does not cover are left out, and the report names them.
 */
export function capsuleToSimpleJson(capsule: unknown): CapsuleToSimpleJsonResult {
  const { file, notes } = jsonLdToSimple(capsule);
  const mapped: string[] = [];
  const notCarried: string[] = [];
  const warnings: string[] = [];

  mapped.push(`Capsule objects written as simple JSON: ${itemList(file)}`);

  const left = new Map<string, number>();
  for (const { type } of notes.leftovers) left.set(type, (left.get(type) ?? 0) + 1);
  if (left.size) {
    notCarried.push(
      `Capsule objects of a class this tool has no simple JSON keys for, or that nothing links to an organization: ${[...left]
        .map(([type, n]) => `${n} ${shortKey(type)}`)
        .join(", ")}`,
    );
  }
  const unread = new Set<string>();
  let standIns = 0;
  let commonForm = false;
  walk(file, ({ item, cls }) => {
    for (const property of notes.unread.get(item) ?? []) unread.add(`${cls}.${property}`);
    if (item[X_FROM_REPORT] === true) standIns += listOf(item.reports).length;
    if (item[X_FINANCIAL_INFORMATION] !== undefined) commonForm = true;
  });
  if (unread.size) notCarried.push(`Properties this tool has no simple JSON key for: ${[...unread].join(", ")}`);
  notCarried.push("The @id of every object (simple JSON has no web addresses; an id is kept only where something points to an item, and is made from its name)");

  if (standIns) {
    warnings.push(
      `${standIns} report(s) are not linked to an indicator in the capsule. A report cannot stand alone in simple JSON, so each got an indicator named after the report, marked "${X_FROM_REPORT}".`,
    );
  }
  if (commonForm) warnings.push(COMMON_FORM_NOTE);

  return { simple: file, report: { title: `Capsule (simple JSON) for ${title(file)}`, ...summary(file), mapped, notCarried, warnings } };
}

/**
 * Write a capsule in simple JSON as a JSON-LD capsule. Takes a parsed file from
 * any tool: keys this converter's key table does not cover are left out, and
 * the report names them.
 */
export function simpleJsonToCapsule(simple: unknown, options: SimpleJsonToCapsuleOptions = {}): SimpleJsonToCapsuleResult {
  const { file, unknownKeys, problems } = readSimpleJson(simple);
  if (!file.organizations.length) throw new Error("The simple JSON capsule has no organizations.");
  const mapped: string[] = [];
  const notCarried: string[] = [];
  const warnings: string[] = [];

  // IDs are built on a web address. With none in the file and none given, fall back the way a backpack does.
  let base = options.base;
  if (!base && !file.organizations.some((o) => firstText(o.webAddress))) {
    const first = file.organizations[0];
    base = fallbackBase(einOf(first), String(first.legalName ?? ""));
    warnings.push(`The file has no web address, so IDs were minted under "${base}". Pass a base IRI (--base https://…) to use the org's own domain.`);
  }

  // The CIDS validation rules ask every indicator for a unit description.
  const written = simpleToJsonLd(file, { base, format: options.format, unitWhenMissing: "unspecified" });
  mapped.push(`Simple JSON items written to the capsule: ${itemList(file)}`);
  const years = file.organizations.reduce((n, o) => n + listOf(o[X_FINANCIAL_INFORMATION]).filter(isItem).length, 0);
  if (years) mapped.push(`${years} financial year(s) → Common Form FinancialInformation`);

  // A key the table does not know is reported once, whether the reader or the writer met it.
  const skipped = [...new Set([...unknownKeys, ...written.notWritten])];
  if (skipped.length) notCarried.push(`Keys with no place in the capsule yet (this tool's key table does not cover them): ${skipped.join(", ")}`);
  for (const name of written.unitMissing) warnings.push(`Indicator "${name}" has no unit; wrote unitDescription "unspecified".`);
  if (written.codesNotExpanded.length) {
    warnings.push(
      `${written.codesNotExpanded.length} code(s) were written as they are, because this tool does not know the URL their prefix stands for: ${written.codesNotExpanded.join(", ")}`,
    );
  }
  warnings.push(...problems.map(problemLine));

  return { capsule: written.capsule, report: { ...summary(file), mapped, notCarried, warnings } };
}

/** A problem a file can be read in spite of, as a line for a report. */
export const problemLine = (p: SimpleProblem): string => `In the simple JSON capsule, ${p.path}: ${p.message}`;

const title = (file: SimpleFile): string => {
  const names = file.organizations.map((o) => o.legalName).filter(Boolean);
  return names.length > 1 ? `${names[0]} and ${names.length - 1} other organization(s)` : String(names[0] ?? "a capsule");
};

/** "2 Organization, 3 Indicator, 3 IndicatorReport" */
const itemList = (file: SimpleFile): string =>
  [...countItems(file)].map(([cls, n]) => `${n} ${cls}`).join(", ") || "nothing";

function summary(file: SimpleFile): Pick<Report, "organization" | "counts"> {
  const counts = countItems(file);
  return {
    organization: title(file),
    counts: {
      indicators: counts.get("Indicator") ?? 0,
      indicatorReports: counts.get("IndicatorReport") ?? 0,
      financialYears: file.organizations.reduce((n, o) => n + listOf(o[X_FINANCIAL_INFORMATION]).filter(isItem).length, 0),
      programs: counts.get("Program") ?? 0,
      outcomes: counts.get("Outcome") ?? 0,
    },
  };
}
