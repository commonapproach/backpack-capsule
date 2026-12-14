import { stringify } from "yaml";
import { shortKey, type JsonLdNotes } from "./jsonld-to-simple.js";
import {
  KEY_TABLE,
  SCHEME_US_EIN,
  X_FINANCIAL_INFORMATION,
  X_FROM_REPORT,
  X_NAME,
  X_SCHEME,
  firstText,
  isItem,
  isOutside,
  itemsById,
  listOf,
  measureText,
  walk,
  type SimpleAddress,
  type SimpleFile,
  type SimpleIndicator,
  type SimpleOrganization,
  type SimpleOrganizationID,
  type SimpleOrganizationProfile,
  type SimpleOutcome,
  type SimplePerson,
  type SimpleProgram,
  type SimpleReport,
  type SimpleUnitOfMeasure,
  type Link,
} from "./simple.js";
import { datePart, reportingPeriod, type Report } from "./report.js";

export interface ToBackpackOptions {
  /** Which organization to write, by @id or legal name. Needed when a capsule holds several. */
  organization?: string;
  /** Value for `last_updated` (YYYY-MM-DD). Left out when not given, so output is repeatable. */
  today?: string;
}

export interface SimpleToBackpackOptions extends ToBackpackOptions {
  /**
   * Notes from reading a JSON-LD capsule into the file. With them the report
   * also lists what the capsule held and the file does not, an organization
   * can be chosen by its @id, and things with no name are called by their @id.
   */
  source?: JsonLdNotes;
}

export interface ToBackpackResult {
  /** A draft organization.md. Sections the capsule has no data for are left as placeholders. */
  markdown: string;
  report: Report;
}

const PLACEHOLDER = "<!-- Org to complete -->";

/**
 * Write one organization of a capsule in simple JSON as a draft Digital Backpack
 * organization.md.
 */
export function simpleToBackpack(file: SimpleFile, options: SimpleToBackpackOptions = {}): ToBackpackResult {
  const source = options.source;
  const originOf = (item: object | undefined) => (item ? source?.origin.get(item) : undefined);
  const byId = itemsById(file);
  /** A link entry as the item it stands for. Nothing for a code or a URL: that is outside the file. */
  const itemOf = <T extends object>(entry: Link<T> | undefined): T | undefined => {
    if (typeof entry === "string") return isOutside(entry) ? undefined : (byId.get(entry)?.item as T | undefined);
    return entry ?? undefined;
  };
  const itemsOf = <T extends object>(list: Link<T> | Link<T>[] | undefined): T[] =>
    unique(
      listOf(list)
        .map(itemOf)
        .filter((item): item is T => Boolean(item)),
    );

  const mapped: string[] = [];
  const notCarried: string[] = [];
  const warnings: string[] = [];
  const used = new Set<object>();

  // ---- Which organization? -------------------------------------------------
  const orgs = file.organizations;
  const org = pickOrganization(orgs, options.organization, source);
  used.add(org);
  const name = org.legalName ?? org[X_NAME];
  if (!name) throw new Error("The organization in the capsule has no legal name, and a backpack needs a `name`.");
  mapped.push("Organization.hasLegalName → name");
  const others = orgs.filter((o) => o !== org);
  if (others.length) {
    notCarried.push(
      `${others.length} other organization(s) in the capsule: ${others.map((o) => o.legalName ?? originOf(o)?.id ?? o.id).join("; ")}`,
    );
    for (const o of others) used.add(o);
  }

  // ---- Frontmatter ---------------------------------------------------------
  const front: string[] = ['schema_version: "0.1"', `name: ${yaml(name)}`];

  const ids = itemsOf<SimpleOrganizationID>(org.organizationIDs);
  let hasEin = false;
  for (const id of ids) {
    used.add(id);
    const identifier = id.identifier?.trim();
    if (!identifier) continue;
    const ein = asEin(identifier, id[X_SCHEME] === SCHEME_US_EIN);
    if (ein && !hasEin) {
      front.push(`ein: "${ein}"`);
      mapped.push("OrganizationID.hasIdentifier → ein");
      hasEin = true;
    } else {
      front.push(`# ein: the capsule has the identifier ${oneLine(identifier)}, which is not a US EIN`);
      notCarried.push(`Organization identifier ${oneLine(identifier)} (not a US EIN; the backpack has no field for other identifiers)`);
    }
  }
  if (!hasEin && !ids.length) warnings.push("The capsule has no organization identifier, so `ein` is missing.");

  // Collected below, written here: the fiscal year end is inferred from periods.
  const fiscalYearEndSlot = front.length;

  const website = firstText(org.webAddress);
  if (website) {
    front.push(`website: ${yaml(website)}`);
    mapped.push("Organization.hasWebAddress → website");
  } else {
    warnings.push("The capsule has no website for the organization (IDs are not treated as a website).");
  }

  const address = itemsOf<SimpleAddress>(org.addresses)[0];
  if (address) {
    used.add(address);
    const hq = [
      ["city", address.addressLocality],
      ["state", address.addressRegion],
      ["country", address.addressCountry],
    ].filter(([, v]) => v);
    if (hq.length) {
      front.push("hq:", ...hq.map(([k, v]) => `  ${k}: ${yaml(v as string)}`));
      mapped.push("Address → hq (city, state, country)");
      if (address.streetAddress || address.postalCode) {
        notCarried.push("Street address and postal code (the backpack `hq` holds city, state and country only)");
      }
    }
  }
  if (options.today) front.push(`last_updated: ${options.today}`);

  // ---- Mission -------------------------------------------------------------
  let mission = PLACEHOLDER;
  const purpose = firstText(org.purpose);
  if (purpose) {
    mission = prose(purpose);
    mapped.push("Organization.hasPurpose → Mission");
  } else if (org.description) {
    mission = `<!-- Taken from the organization's description in the capsule; org should confirm or replace. -->\n${prose(org.description)}`;
    mapped.push("Organization.hasDescription → Mission (marked for the org to confirm)");
    warnings.push("The capsule has no mission (hasPurpose), so Mission was filled from the organization's description. Check it reads as a mission.");
  }

  // ---- Indicators and reports → metrics -------------------------------------
  const indicators = itemsOf<SimpleIndicator>(org.indicators);
  const outcomes = itemsOf<SimpleOutcome>(org.outcomes);
  // An outcome lists its indicators; a backpack metric needs the outcome it sits under.
  const outcomeOf = new Map<SimpleIndicator, SimpleOutcome>();
  for (const outcome of [...outcomes, ...others.flatMap((o) => itemsOf<SimpleOutcome>(o.outcomes))]) {
    for (const indicator of itemsOf<SimpleIndicator>(outcome.indicators)) {
      if (!outcomeOf.has(indicator)) outcomeOf.set(indicator, outcome);
    }
  }

  interface Metric {
    metric: string;
    value: string;
    numeric: boolean;
    unit?: string;
    year?: number;
    note?: string;
  }
  const groups = new Map<SimpleOutcome | undefined, { metrics: Metric[]; noData: string[] }>();
  const fiscalYearEnds = new Set<string>();
  let reportCount = 0;
  let oddPeriods = 0;
  let textValues = 0;
  let duplicatePairs = 0;
  let fromReports = 0;

  for (const ind of indicators) {
    used.add(ind);
    // An indicator made from reports that had none: the name is the report's own.
    const standIn = ind[X_FROM_REPORT] === true;
    const metricName = oneLine(ind.name ?? originOf(ind)?.id ?? "unnamed indicator");
    const outcome = outcomeOf.get(ind);
    let group = groups.get(outcome);
    if (!group) groups.set(outcome, (group = { metrics: [], noData: [] }));

    const rows = itemsOf<SimpleReport>(ind.reports).map((r) => ({ r, period: readPeriod(r) }));
    // Newest year first; reports with no date go last.
    rows.sort((a, b) => (b.period.end ?? "").localeCompare(a.period.end ?? ""));

    const years = new Set<number | undefined>();
    let written = 0;
    for (const { r, period } of rows) {
      used.add(r);
      if (r.value === undefined) {
        warnings.push(`Report "${oneLine(r.name ?? originOf(r)?.id ?? metricName)}" has no value, so it was left out.`);
        continue;
      }
      const value = measureText(r.value);
      const numeric = typeof r.value === "number" || isNumber(value);
      if (!numeric) textValues++;
      if (period.fiscalYearEnd) fiscalYearEnds.add(period.fiscalYearEnd);
      if (period.note) oddPeriods++;
      if (period.year === undefined) warnings.push(`Report for "${metricName}" has no end date, so its metric has no year.`);
      if (years.has(period.year)) duplicatePairs++;
      years.add(period.year);

      const unit = ind.unit ?? itemOf<SimpleUnitOfMeasure>(r.unitOfMeasure)?.label;
      const note = [!standIn && ind.description, r.comment && `Comment: ${r.comment}`, period.note]
        .filter((part): part is string => Boolean(part))
        .map((part) => oneLine(part))
        // Only add full stops between parts, so a lone description is copied unchanged.
        .map((part, i, all) => (i < all.length - 1 ? sentence(part) : part))
        .join(" ");
      group.metrics.push({ metric: metricName, value, numeric, unit: unit && oneLine(unit), year: period.year, note: note || undefined });
      reportCount++;
      written++;
    }
    if (standIn) fromReports += written;
    else if (!written) group.noData.push(metricName);
  }
  if (fromReports) {
    warnings.push(`${fromReports} report(s) are not linked to an indicator in the capsule, so the report's own name was used as the metric name.`);
  }

  const realIndicators = indicators.filter((ind) => ind[X_FROM_REPORT] !== true);
  const metricTotal = [...groups.values()].reduce((n, g) => n + g.metrics.length, 0);
  if (metricTotal) {
    mapped.push(`${realIndicators.length} Indicator(s) + ${reportCount} IndicatorReport(s) → ${metricTotal} metric(s)`);
  } else {
    warnings.push("The capsule has no indicator reports for this organization, so the Metrics section is empty.");
  }
  if (oddPeriods) {
    warnings.push(
      `${oddPeriods} report(s) cover a period that is not one full year. A backpack metric only has a year, so the exact period was added to the methodology note.`,
    );
  }
  if (textValues) warnings.push(`${textValues} report value(s) are text, not numbers; they were copied as text.`);
  if (duplicatePairs) {
    warnings.push(`${duplicatePairs} metric(s) have more than one report for the same year; all were written, so check them.`);
  }

  // ---- Programs, with the outcomes each one tracks ---------------------------
  const programs = itemsOf<SimpleProgram>(org.programs);
  const inPrograms = new Set<SimpleOutcome>();
  const programDetailsLeft = new Set<string>();
  const programBlocks: string[] = [];
  for (const program of programs) {
    used.add(program);
    const programName = inline(program.name ?? (shortKey(originOf(program)?.id ?? "") || "Unnamed program"));
    const tracked = itemsOf<SimpleOutcome>(program.outcomes);
    for (const o of tracked) inPrograms.add(o);
    const lines = [`### ${programName}`, "", `- **Type**: ${PLACEHOLDER}`];
    if (program.description) lines.push(bullet("Description", program.description));
    lines.push(`- **Population served**: ${PLACEHOLDER}`);
    if (tracked.length) {
      lines.push(bullet("Outcomes tracked", listText(tracked.map((o) => o.name ?? shortKey(originOf(o)?.id ?? "outcome")))));
    }
    programBlocks.push(lines.join("\n"));
    for (const detail of source?.unread.get(program) ?? []) programDetailsLeft.add(detail);
  }
  if (programs.length) {
    mapped.push(
      `${programs.length} Program(s) → Programs${inPrograms.size ? `, with ${inPrograms.size} Outcome(s) under "Outcomes tracked"` : ""}`,
    );
  }
  if (programDetailsLeft.size) {
    notCarried.push(`Program details with no backpack field: ${[...programDetailsLeft].join(", ")}`);
  }

  const usedOutcomes = unique([...outcomes, ...inPrograms]);
  for (const o of usedOutcomes) used.add(o);
  const looseOutcomes = usedOutcomes.filter((o) => !inPrograms.has(o));
  if (looseOutcomes.length) {
    notCarried.push(
      `${looseOutcomes.length} Outcome(s) that no Program in the capsule links to: a backpack lists outcomes under a program, so they appear only as comments (in Theory of change and above each group of metrics)`,
    );
  }
  const linkedGroups = [...groups.keys()].filter((o) => o && inPrograms.has(o)).length;
  if (linkedGroups) {
    notCarried.push(
      `Which indicators measure ${linkedGroups} of the outcomes (a backpack metric has no outcome field, so the link is kept as a comment above each group of metrics)`,
    );
  }

  // ---- Common Form financials ----------------------------------------------
  const financials = listOf(org[X_FINANCIAL_INFORMATION])
    .filter(isItem)
    .map((f) => {
      const figures = isItem(f.financialIndicators) ? f.financialIndicators : undefined;
      return {
        date: datePart(typeof f.year === "string" ? f.year : undefined),
        revenue: amount(figures?.totalRevenues),
        expenses: amount(figures?.totalExpenses),
        extra: figures ? Object.keys(figures).filter((k) => k !== "totalRevenues" && k !== "totalExpenses") : [],
      };
    })
    .filter((f) => f.date)
    .sort((a, b) => (b.date as string).localeCompare(a.date as string));

  let financialSection = PLACEHOLDER;
  if (financials.length) {
    const latest = financials[0];
    const date = latest.date as string;
    fiscalYearEnds.add(date.slice(5));
    const lines = [`- **Fiscal year**: ${date.slice(0, 4)}`];
    if (latest.revenue && isNumber(latest.revenue)) lines.push(`- **Revenue**: ${money(latest.revenue)}`);
    if (latest.expenses && isNumber(latest.expenses)) lines.push(`- **Expenses**: ${money(latest.expenses)}`);
    financialSection = lines.join("\n");
    mapped.push(`Common Form FinancialInformation ${date.slice(0, 4)} → Financials`);
    if (financials.length > 1) notCarried.push(`${financials.length - 1} earlier financial year(s) (a backpack holds one)`);
    if (latest.extra.length) notCarried.push(`Other financial figures: ${latest.extra.map(commonFormProperty).join(", ")}`);
  }

  // A fiscal year end is only written when the capsule gives real evidence for it:
  // a financial year, or impact periods that are full years but not calendar years.
  const evidence = [...fiscalYearEnds].filter((d) => d !== "12-31" || financials.length);
  if (evidence.length === 1) {
    front.splice(fiscalYearEndSlot, 0, `fiscal_year_end: "${evidence[0]}"`);
    mapped.push(`reporting periods → fiscal_year_end ${evidence[0]} (inferred)`);
    warnings.push(`fiscal_year_end "${evidence[0]}" was inferred from the reporting periods in the capsule; confirm it.`);
  } else if (evidence.length > 1) {
    warnings.push(`Reports end on different dates (${evidence.join(", ")}), so no fiscal_year_end was written.`);
  }

  // ---- Contact -------------------------------------------------------------
  const people = unique([
    ...itemsOf<SimplePerson>(org.contacts),
    ...itemsOf<SimpleOrganizationProfile>(org.organizationProfiles).flatMap((p) => itemsOf<SimplePerson>(p.primaryContact)),
  ]);
  const contactLines: string[] = [];
  for (const person of people) {
    used.add(person);
    const email = firstText(person.email);
    const personName = [person.givenName, person.familyName].filter(Boolean).join(" ") || person[X_NAME];
    if (!email) continue;
    contactLines.push(`- primary contact${personName ? ` (${prose(personName)})` : ""}: <${oneLine(email)}>`);
  }
  if (contactLines.length) {
    mapped.push(`${contactLines.length} contact(s) → Contact`);
    warnings.push("A named contact was copied from the capsule; confirm they are happy to be listed before sharing.");
  }

  // ---- Everything else in the capsule --------------------------------------
  // What the capsule held and the file does not, then what the file holds and
  // this backpack has no field for, in the order the capsule lists them.
  const left: Array<{ type: string; index: number }> = [...(source?.leftovers ?? [])];
  walk(file, ({ item, cls }) => {
    if (used.has(item) || cls === "UnitOfMeasure") return;
    const origin = originOf(item);
    // An object written inside another one is not counted on its own.
    if (source && (!origin || origin.index < 0)) return;
    left.push({ type: origin ? (origin.type ?? "untyped object") : KEY_TABLE[cls].type, index: origin?.index ?? Number.MAX_SAFE_INTEGER });
  });
  left.sort((a, b) => a.index - b.index);
  const leftovers = new Map<string, number>();
  for (const { type } of left) leftovers.set(type, (leftovers.get(type) ?? 0) + 1);
  if (leftovers.size) {
    notCarried.push(
      `Capsule content with no backpack field${others.length ? ", or belonging to the other organizations" : ""}: ${[...leftovers].map(([t, n]) => `${n} ${shortKey(t)}`).join(", ")}`,
    );
  }
  notCarried.push(
    `Not in a capsule, left for the org to complete: ${[
      "Theory of change",
      ...(programs.length ? [] : ["Programs"]),
      "Governance",
      "Data posture",
      "What we're looking for",
    ].join(", ")}`,
  );

  // ---- Write the markdown ---------------------------------------------------
  const outcomeName = (o: SimpleOutcome, fallback: string) => o.name ?? originOf(o)?.id ?? fallback;
  // Outcomes already listed under a program are repeated here only when they have a description to keep.
  const theoryOutcomes = usedOutcomes.filter((o) => !inPrograms.has(o) || o.description);
  const theory = theoryOutcomes.length
    ? `<!-- Org to complete. For reference, the capsule reports on these outcomes:\n${theoryOutcomes
        .map((o) => `- ${comment(outcomeName(o, "outcome"))}${o.description ? `: ${comment(o.description)}` : ""}`)
        .join("\n")}\n-->`
    : PLACEHOLDER;

  const metricYaml: string[] = ["metrics:"];
  if (!metricTotal) metricYaml[0] = "metrics: []";
  for (const [outcome, group] of groups) {
    if (outcome) metricYaml.push(`  # Outcome: ${comment(outcomeName(outcome, ""))}`);
    else if (groups.size > 1) metricYaml.push("  # Not linked to an outcome");
    for (const m of group.metrics) {
      metricYaml.push(`  - metric: ${yaml(m.metric)}`);
      metricYaml.push(`    value: ${m.numeric ? m.value : yaml(m.value)}`);
      if (m.unit) metricYaml.push(`    unit: ${yaml(m.unit)}`);
      if (m.year !== undefined) metricYaml.push(`    year: ${m.year}`);
      if (m.note) metricYaml.push("    methodology_note: >", ...wrap(fenceSafe(m.note), 72).map((l) => `      ${l}`));
      metricYaml.push("");
    }
    if (group.noData.length) {
      metricYaml.push("  # In the capsule with no reported data yet:");
      for (const n of group.noData) metricYaml.push(`  # - metric: ${comment(n)}`);
      metricYaml.push("");
    }
  }
  while (metricYaml[metricYaml.length - 1] === "") metricYaml.pop();

  const markdown = [
    "---",
    ...front,
    "---",
    "",
    `<!-- Draft written from a CIDS capsule by backpack-capsule. Sections marked "Org to complete" have no data in the capsule. -->`,
    "",
    "## Mission",
    "",
    mission,
    "",
    "## Theory of change",
    "",
    theory,
    "",
    "## Programs",
    "",
    programBlocks.length ? programBlocks.join("\n\n") : PLACEHOLDER,
    "",
    "## Financials",
    "",
    financialSection,
    "",
    "## Metrics",
    "",
    "```yaml",
    ...metricYaml,
    "```",
    "",
    "## Governance",
    "",
    PLACEHOLDER,
    "",
    "## Data posture",
    "",
    PLACEHOLDER,
    "",
    "## Contact",
    "",
    contactLines.length ? contactLines.join("\n") : PLACEHOLDER,
    "",
    "## What we're looking for",
    "",
    PLACEHOLDER,
    "",
  ].join("\n");

  return {
    markdown,
    report: {
      title: `Draft backpack for ${name}`,
      organization: name,
      mapped,
      notCarried,
      warnings,
      counts: {
        indicators: realIndicators.length,
        indicatorReports: reportCount,
        financialYears: financials.length ? 1 : 0,
        programs: programs.length,
        outcomes: inPrograms.size,
      },
    },
  };
}

function pickOrganization(orgs: SimpleOrganization[], wanted: string | undefined, source: JsonLdNotes | undefined): SimpleOrganization {
  if (!orgs.length) throw new Error("The capsule has no cids:Organization.");
  const iri = (o: SimpleOrganization) => source?.origin.get(o)?.id;
  const label = (o: SimpleOrganization) =>
    `${o.legalName ?? "(no name)"} — ${source ? (iri(o) ?? "(no @id)") : (o.id ?? "(no id)")}`;
  if (wanted) {
    const match = orgs.find((o) => iri(o) === wanted || o.id === wanted || o.legalName?.toLowerCase() === wanted.toLowerCase());
    if (!match) throw new Error(`No organization "${wanted}" in the capsule. It has:\n${orgs.map((o) => `  ${label(o)}`).join("\n")}`);
    return match;
  }
  if (orgs.length === 1) return orgs[0];
  // An organization has data when it has indicators: reports sit inside them.
  const owners = orgs.filter((o) => listOf(o.indicators).length > 0);
  if (owners.length === 1) return owners[0];
  const list = (owners.length ? owners : orgs).map((o) => `  ${label(o)}`).join("\n");
  throw new Error(
    `The capsule holds ${owners.length || orgs.length} organizations with data. A backpack describes one, so choose it with --org "<name or @id>":\n${list}`,
  );
}

const unique = <T>(items: T[]): T[] => [...new Set(items)];

// ---- dates, numbers ---------------------------------------------------------

/**
 * A backpack metric has only a `year`. Use the year the period ends in, and keep
 * the exact dates in a note when the period is not one full year.
 */
function readPeriod(report: SimpleReport): { year?: number; end?: string; note?: string; fiscalYearEnd?: string } {
  // The date as written, not shifted to UTC: "2025-12-31T12:00:00-08:00" is 31 December.
  const start = datePart(report.start);
  const end = datePart(report.end);
  if (!end) return {};
  let year = Number(end.slice(0, 4));
  if (!start) return { year, end };
  const full = reportingPeriod(year, end.slice(5));
  if (full.startDate === start && full.endDate === end) return { year, end, fiscalYearEnd: end.slice(5) };
  // A period written as ending on 1 January belongs to the year before.
  if (end.slice(5) === "01-01" && Number(start.slice(0, 4)) < year) year -= 1;
  return { year, end, note: `Reporting period: ${start} to ${end}.` };
}

const isNumber = (v: string) => /^-?\d+(\.\d+)?$/.test(v);

/** A Common Form figure as text: a number, or text that could not be kept as one. */
const amount = (v: unknown): string | undefined =>
  typeof v === "number" && Number.isFinite(v) ? String(v) : typeof v === "string" ? v.trim() || undefined : undefined;

/** The Common Form property behind a key of the x- field: totalAssets → cfo:hasTotalAssets. */
const commonFormProperty = (key: string) => `cfo:has${key.charAt(0).toUpperCase()}${key.slice(1)}`;

function money(v: string): string {
  const [whole, frac] = v.replace(/^-/, "").split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  // Cents are written with two digits: 1234.5 is $1,234.50.
  const cents = frac && Number(frac) ? `.${frac.padEnd(2, "0")}` : "";
  return `${v.startsWith("-") ? "-" : ""}$${grouped}${cents}`;
}

/** "12-3456789", or nine digits when the identifier is known to be a US EIN. */
function asEin(identifier: string, isEin: boolean): string | undefined {
  const id = identifier.trim();
  if (/^\d{2}-\d{7}$/.test(id)) return id;
  if (/^\d{9}$/.test(id) && isEin) return `${id.slice(0, 2)}-${id.slice(2)}`;
  return undefined;
}

// ---- writing safe markdown and YAML ----------------------------------------

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
/** End with a full stop, so joined notes read as sentences. */
const sentence = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`);
/** A code fence inside the text would end the metrics block early. */
const fenceSafe = (s: string) => s.replace(/`{3,}/g, "'''");
/** A YAML value on one line, quoted when it needs to be. */
const yaml = (s: string) => stringify(fenceSafe(oneLine(s)), { lineWidth: 0 }).trimEnd();
/** Text for inside an HTML or YAML comment. */
const comment = (s: string) => fenceSafe(oneLine(s)).replace(/--+>/g, "→").replace(/<!--/g, "");
/** One line of body text that cannot open or close a comment. */
const inline = (s: string) => oneLine(s).replace(/<!--/g, "&lt;!--").replace(/-->/g, "--&gt;");
/** Paragraph text: must not open a comment or start a heading. */
const prose = (s: string) =>
  wrap(inline(s), 78)
    // Wrapping can move a "#" to the start of a line, where it would read as a heading.
    .map((line) => line.replace(/^#/, "\\#"))
    .join("\n");
/** A `- **Label**: text` bullet, wrapped the way the backpack examples wrap them. */
const bullet = (label: string, value: string) =>
  wrap(`- **${label}**: ${inline(value)}`, 78)
    .map((line, i) => (i ? line.replace(/^#/, "\\#") : line))
    .join("\n  ");
/**
 * Items for one bullet, in the form the backpack parser splits again: commas
 * between items, or semicolons when an item holds a comma.
 */
function listText(items: string[]): string {
  const clean = items.map((item) => oneLine(item).replace(/;/g, ",")).filter(Boolean);
  if (!clean.some((item) => item.includes(","))) return clean.join(", ");
  return clean.join("; ") + (clean.length === 1 ? ";" : "");
}

function wrap(s: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of s.split(" ")) {
    if (line && line.length + 1 + word.length > width) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) lines.push(line);
  return lines;
}
