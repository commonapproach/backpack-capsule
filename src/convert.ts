import { backpackToSimple, noUnitWarning, type BackpackToSimpleOptions } from "./backpack-to-simple.js";
import {
  COMMON_FORM_NOTE,
  SCHEME_US_EIN,
  X_FINANCIAL_INFORMATION,
  X_SCHEME,
  firstText,
  listOf,
  type SimpleFile,
  type SimpleOrganization,
  type SimpleOrganizationID,
} from "./simple.js";
import { simpleToJsonLd, type Capsule, type SimpleToJsonLdOptions } from "./simple-to-jsonld.js";
import { slug, type Report } from "./report.js";

export { CIDS_CONTEXT, CFO_NAMESPACE, type Capsule, type JsonLdNode } from "./simple-to-jsonld.js";
export { formatReport, reportingPeriod, slug, type Report } from "./report.js";

export interface ConvertOptions extends BackpackToSimpleOptions {
  /** Base IRI for every minted @id. Defaults to the backpack `website`. */
  base?: string;
  /**
   * "array" (default): a list of objects, each with its own @context, like
   * Common Approach's sample capsules. "graph": one @context plus @graph.
   */
  format?: SimpleToJsonLdOptions["format"];
  /** Emit revenue/expenses with the Common Form (cfo) vocabulary. Default true. */
  commonForm?: boolean;
}

export interface ConvertResult {
  capsule: Capsule;
  report: Report;
}

export interface ToSimpleJsonResult {
  /** The capsule as simple JSON: plain JSON with no linked data, format "cids-simple/0.1". */
  simple: SimpleFile;
  report: Report;
}

/**
 * Convert the text of a Digital Backpack `organization.md` into a capsule
 * written as simple JSON (plain JSON, no linked data). It holds the same data
 * as the JSON-LD capsule `convert()` gives.
 */
export function toSimpleJson(markdown: string, options: BackpackToSimpleOptions = {}): ToSimpleJsonResult {
  const { file, report } = backpackToSimple(markdown, options);
  const hasFigures = file.organizations.some((o) => o[X_FINANCIAL_INFORMATION] !== undefined);
  return { simple: file, report: hasFigures ? { ...report, warnings: [...report.warnings, COMMON_FORM_NOTE] } : report };
}

/**
 * Convert the text of a Digital Backpack `organization.md` into a CIDS capsule.
 * Two steps: the backpack is read into simple JSON, and the simple JSON is
 * written as JSON-LD.
 */
export function convert(markdown: string, options: ConvertOptions = {}): ConvertResult {
  const { file, report } = backpackToSimple(markdown, options);
  const org = file.organizations[0];
  const warnings: string[] = [];

  const base = resolveBase(options.base, firstText(org.webAddress), einOf(org), report.organization, warnings);

  // The CIDS validation rules ask every indicator for a unit description.
  const written = simpleToJsonLd(file, { base, format: options.format, unitWhenMissing: "unspecified" });
  const filled = new Map(
    written.unitMissing.map((metric) => [noUnitWarning(metric), `Metric "${metric}" has no unit; wrote unitDescription "unspecified".`]),
  );
  const notCarried = written.notWritten.length
    ? [...report.notCarried, `Not written to the capsule: ${written.notWritten.join(", ")}`]
    : report.notCarried;

  return {
    capsule: written.capsule,
    report: { ...report, notCarried, warnings: [...warnings, ...report.warnings.map((w) => filled.get(w) ?? w)] },
  };
}

/** An organization's US EIN, when it has one. */
export function einOf(org: SimpleOrganization): string | undefined {
  return listOf(org.organizationIDs)
    .filter((id): id is SimpleOrganizationID => typeof id !== "string")
    .find((id) => id[X_SCHEME] === SCHEME_US_EIN)?.identifier;
}

/** What IDs are built on when an organization has no web address and no base was given. */
export function fallbackBase(ein: string | undefined, name: string): string {
  return ein ? `urn:ein:${ein.replace(/\D/g, "")}` : `urn:backpack:${slug(name)}`;
}

function resolveBase(
  explicit: string | undefined,
  website: string | undefined,
  ein: string | undefined,
  name: string,
  warnings: string[],
): string {
  const pick = explicit ?? website;
  if (pick) return pick.replace(/\/+$/, "");
  const fallback = fallbackBase(ein, name);
  warnings.push(
    `The backpack has no website, so IDs were minted under "${fallback}". Pass a base IRI (--base https://…) to use the org's own domain.`,
  );
  return fallback;
}
