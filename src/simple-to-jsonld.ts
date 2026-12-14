import {
  KEY_TABLE,
  SCHEME_US_EIN,
  X_FINANCIAL_INFORMATION,
  X_NAME,
  X_SCHEME,
  firstText,
  fromCode,
  isItem,
  isOutside,
  isUnexpandedCode,
  itemsById,
  listOf,
  localName,
  measureText,
  type KeySpec,
  type SimpleClass,
  type SimpleFile,
  type SimpleFinancialInformation,
  type SimpleItem,
} from "./simple.js";
import { datePart, slug } from "./report.js";

export const CIDS_CONTEXT = "https://ontology.commonapproach.org/contexts/cidsContext.jsonld";
export const CFO_NAMESPACE = "https://ontology.commonapproach.org/cfo#";

export type JsonLdNode = Record<string, unknown>;
export type Capsule = JsonLdNode[] | { "@context": unknown; "@graph": JsonLdNode[] };

export interface SimpleToJsonLdOptions {
  /** Base IRI for every minted @id. Defaults to each organization's web address, or failing that the first one in the file. */
  base?: string;
  /**
   * "array" (default): a list of objects, each with its own @context, like
   * Common Approach's sample capsules. "graph": one @context plus @graph.
   */
  format?: "array" | "graph";
  /** Written as `unitDescription` on an indicator that has no unit, because the CIDS validation rules ask for one. */
  unitWhenMissing?: string;
}

export interface SimpleToJsonLdResult {
  capsule: Capsule;
  /** Names of the indicators that got `unitWhenMissing`. */
  unitMissing: string[];
  /** Content of the file that has no place in the capsule, as `Class.key`. */
  notWritten: string[];
  /** Codes written as they are, because this converter does not know the URL their prefix stands for. */
  codesNotExpanded: string[];
}

/** Terms the CIDS JSON-LD context defines, so they are written bare. Any other property keeps its prefix. */
const CONTEXT_TERMS = new Set([
  "hasLegalName",
  "hasName",
  "hasDescription",
  "hasPurpose",
  "hasWebAddress",
  "hasAddress",
  "hasID",
  "hasContact",
  "hasProgram",
  "hasOutcome",
  "hasIndicator",
  "hasIndicatorReport",
  "forOrganization",
  "forIndicator",
  "forOutcome",
  "hasIdentifier",
  "issuedBy",
  "streetAddress",
  "extendedAddress",
  "postOfficeBoxNumber",
  "addressLocality",
  "addressRegion",
  "postalCode",
  "addressCountry",
  "givenName",
  "familyName",
  "hasEmail",
  "hasComment",
  "value",
  "hasNumericalValue",
  "unit_of_measure",
  "unitDescription",
  "startedAtTime",
  "endedAtTime",
  "label",
]);

/** The key a property is written under in a capsule that declares the CIDS context. */
export function jsonLdKey(property: string): string {
  const local = localName(property);
  return CONTEXT_TERMS.has(local) ? local : property;
}

const key = (cls: SimpleClass, k: string): string => {
  const spec = KEY_TABLE[cls].keys.find((s) => s.key === k) as KeySpec;
  return jsonLdKey(spec.property);
};

/**
 * Write a capsule in simple JSON as a CIDS capsule in JSON-LD. Everything linked
 * data needs and simple JSON leaves out is added here: an @id for every
 * item, its @type, each link from both ends, a Measure around each number, and
 * a time on each date.
 */
export function simpleToJsonLd(file: SimpleFile, options: SimpleToJsonLdOptions = {}): SimpleToJsonLdResult {
  const byId = itemsById(file);
  const unitMissing: string[] = [];
  const notWritten = new Set<string>();
  const codesNotExpanded = new Set<string>();
  const nodes: JsonLdNode[] = [];
  let usesCfo = false;

  // ---- Pass 1: an @id for every item, in the order the capsule lists them ----
  interface Placed {
    item: SimpleItem;
    cls: SimpleClass;
    iri: string;
    /** The organization the item sits in (itself, for an organization), and the base its IDs are built on. */
    org: Placed;
    base: string;
    /** The item this one is written inside. For a report, its indicator. */
    parent?: Placed;
  }
  const placed = new Map<SimpleItem, Placed>();
  const taken = new Set<string>();
  const order: Placed[] = [];

  /** `<base>/<Class>/<name as lower-case letters and digits>`; a number is added only if two items would share an @id. */
  const mint = (base: string, className: string, source: string): string => {
    const stem = `${base}/${className}/${slug(source)}`;
    let iri = stem;
    for (let n = 2; taken.has(iri); n++) iri = `${stem}${n}`;
    taken.add(iri);
    return iri;
  };
  const className = (cls: SimpleClass) => localName(KEY_TABLE[cls].type);

  // An organization with no web address of its own borrows the first one in the file.
  const anyAddress = file.organizations.map((o) => firstText(o.webAddress)).find(Boolean);
  for (const organization of file.organizations) {
    const explicit = options.base ?? firstText(organization.webAddress) ?? anyAddress;
    if (!explicit) {
      throw new Error(
        `"${organization.legalName ?? "An organization"}" has no web address to build IDs on. Pass a base IRI.`,
      );
    }
    const base = explicit.replace(/\/+$/, "");
    const orgItem = organization as SimpleItem;
    const org = { item: orgItem, cls: "Organization", base, iri: mint(base, className("Organization"), idSource(orgItem, "Organization", orgItem)) } as Placed;
    org.org = org;
    placed.set(orgItem, org);
    order.push(org);

    // Level by level, so an organization's indicators come before any indicator's reports.
    let level: Placed[] = [org];
    while (level.length) {
      const next: Placed[] = [];
      for (const parent of level) {
        for (const spec of KEY_TABLE[parent.cls].keys) {
          if (spec.kind !== "link" || !spec.target || spec.target === "UnitOfMeasure") continue;
          for (const child of listOf(parent.item[spec.key])) {
            if (!isItem(child) || placed.has(child)) continue;
            // An organization written inside another item is still one of the file's organizations.
            const cls = spec.target;
            const p: Placed = { item: child, cls, base, iri: mint(base, className(cls), idSource(child, cls, parent.item)), org, parent };
            if (cls === "Organization") p.org = p;
            placed.set(child, p);
            next.push(p);
          }
        }
      }
      order.push(...next);
      level = next;
    }
  }

  /** The IRI a link entry stands for: an item's @id, or the code or URL as a full IRI. */
  const iriOf = (entry: unknown): string | undefined => {
    if (isItem(entry)) return placed.get(entry)?.iri;
    if (typeof entry !== "string" || !entry) return undefined;
    if (isOutside(entry)) {
      if (isUnexpandedCode(entry)) codesNotExpanded.add(entry);
      return fromCode(entry);
    }
    const target = byId.get(entry);
    return target ? placed.get(target.item)?.iri : undefined;
  };

  // Outcome → indicator is written once in the file, and from both ends in a capsule.
  const outcomesOf = new Map<SimpleItem, string[]>();
  for (const p of order) {
    if (p.cls !== "Outcome") continue;
    for (const entry of listOf(p.item.indicators)) {
      const indicator = isItem(entry) ? entry : typeof entry === "string" ? byId.get(entry)?.item : undefined;
      if (!indicator) continue;
      const list = outcomesOf.get(indicator) ?? [];
      list.push(p.iri);
      outcomesOf.set(indicator, list);
    }
  }

  // ---- Pass 2: write each item -----------------------------------------------
  const unitNode = (entry: unknown): unknown => {
    if (isItem(entry)) {
      const node: JsonLdNode = { "@type": KEY_TABLE.UnitOfMeasure.type };
      if (typeof entry.label === "string") node[key("UnitOfMeasure", "label")] = entry.label;
      return node;
    }
    return iriOf(entry);
  };

  for (const p of order) {
    const { item, cls } = p;
    const node: JsonLdNode = { "@type": KEY_TABLE[cls].type, "@id": p.iri };
    const links: Array<[string, unknown]> = [];

    for (const spec of KEY_TABLE[cls].keys) {
      const value = item[spec.key];
      if (value === undefined) continue;
      const property = jsonLdKey(spec.property);
      if (spec.kind === "text") {
        node[property] = value;
      } else if (spec.kind === "date") {
        // A date with no time gets one: `start` and `end` include both days.
        node[property] = typeof value === "string" && datePart(value) === value ? `${value}${spec.time ?? ""}` : value;
      } else if (spec.kind === "measure") {
        const measure: JsonLdNode = { "@type": "i72:Measure", hasNumericalValue: measureText(value as number | string) };
        if (item.unitOfMeasure !== undefined) measure[key("IndicatorReport", "unitOfMeasure")] = unitNode(item.unitOfMeasure);
        node[property] = measure;
      } else if (spec.target === "UnitOfMeasure") {
        // On a report the unit sits inside the Measure, with the number it belongs to.
        if (cls !== "IndicatorReport" || item.value === undefined) node[property] = unitNode(value);
      } else if (!spec.inverseOnly) {
        const iris = listOf(value).map(iriOf).filter((iri): iri is string => Boolean(iri));
        if (!iris.length) continue;
        links.push([property, spec.many && !(spec.compactOne && iris.length === 1) ? iris : iris[0]]);
      }
    }
    if (cls === "Indicator" && item.unit === undefined && options.unitWhenMissing !== undefined) {
      node[key("Indicator", "unit")] = options.unitWhenMissing;
      unitMissing.push(String(item.name ?? ""));
    }
    // A name CIDS has no key for on this class goes back where it came from.
    if (typeof item[X_NAME] === "string") node.hasName = item[X_NAME];

    // Links back up come before links down, the way Common Approach's sample capsules order them.
    if (cls === "IndicatorReport" && p.parent) node.forIndicator = p.parent.iri;
    if (cls === "Indicator") {
      const outcomes = outcomesOf.get(item) ?? [];
      if (outcomes.length) node.forOutcome = outcomes.length === 1 ? outcomes[0] : outcomes;
    }
    if (KEY_TABLE[cls].forOrganization) node.forOrganization = p.org.iri;
    for (const [property, value] of links) node[property] = value;

    for (const k of Object.keys(item)) {
      if (k === "id" || k === "type" || k === X_NAME) continue;
      if (cls === "Organization" && k === X_FINANCIAL_INFORMATION) continue;
      if (cls === "OrganizationID" && k === X_SCHEME) continue;
      if (!KEY_TABLE[cls].keys.some((s) => s.key === k)) notWritten.add(`${cls}.${k}`);
    }
    nodes.push(node);
  }

  // ---- Common Form financial years, kept in an x- field of the organization ----
  for (const p of order) {
    if (p.cls !== "Organization") continue;
    const years = listOf(p.item[X_FINANCIAL_INFORMATION] as SimpleFinancialInformation[] | undefined).filter(isItem);
    if (!years.length) continue;
    const refs: JsonLdNode[] = [];
    for (const year of years as SimpleFinancialInformation[]) {
      // A fiscal year is named for the year it ends in.
      const iri = mint(p.base, "FinancialInformation", `fy${(year.year ?? "").slice(0, 4)}`);
      const figures: JsonLdNode = { "@type": "cfo:FinancialIndicators" };
      for (const [name, amount] of Object.entries(year.financialIndicators ?? {})) {
        if (typeof amount !== "number" && typeof amount !== "string") continue;
        figures[`cfo:has${name.charAt(0).toUpperCase()}${name.slice(1)}`] = { "@value": measureText(amount), "@type": "xsd:decimal" };
      }
      const node: JsonLdNode = { "@type": "cfo:FinancialInformation", "@id": iri };
      if (year.year) node["cfo:forYear"] = { "@value": year.year, "@type": "xsd:date" };
      node["cfo:hasFinancialIndicators"] = figures;
      nodes.push(node);
      refs.push({ "@id": iri });
    }
    const orgNode = nodes.find((n) => n["@id"] === p.iri) as JsonLdNode;
    orgNode["@type"] = [KEY_TABLE.Organization.type, "cfo:Organization"];
    orgNode["cfo:hasFinancialInformation"] = refs.length === 1 ? refs[0] : refs;
    usesCfo = true;
  }

  const context: unknown = usesCfo ? [CIDS_CONTEXT, { cfo: CFO_NAMESPACE }] : CIDS_CONTEXT;
  const capsule: Capsule =
    options.format === "graph"
      ? { "@context": context, "@graph": nodes }
      : nodes.map((n) => ({ "@context": context, ...n }));
  return { capsule, unitMissing, notWritten: [...notWritten], codesNotExpanded: [...codesNotExpanded] };
}

/** What an item's @id is built from. Same input, same @id. */
function idSource(item: SimpleItem, cls: SimpleClass, parent: SimpleItem): string {
  const s = (v: unknown) => (typeof v === "string" ? v : "");
  switch (cls) {
    case "Organization":
      return s(item.legalName);
    case "OrganizationID":
      return `${item[X_SCHEME] === SCHEME_US_EIN ? "ein" : ""}${s(item.identifier)}`;
    case "Address":
      return `${s(item.streetAddress)}${s(item.addressLocality)}${s(item.postalCode)}`;
    case "Person":
      return `${s(item.givenName)}${s(item.familyName)}` || s(item[X_NAME]) || s(listOf(item.email)[0]);
    case "OrganizationProfile":
      return s(parent.legalName);
    case "IndicatorReport":
      // The indicator it reports on, and the days it covers.
      return `${s(parent.name)}${datePart(s(item.start)) ?? ""}${datePart(s(item.end)) ?? ""}`;
    default:
      return s(item.name);
  }
}
