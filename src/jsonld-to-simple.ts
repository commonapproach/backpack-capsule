import {
  KEY_TABLE,
  SIMPLE_FORMAT,
  SCHEME_US_EIN,
  X_FINANCIAL_INFORMATION,
  X_FROM_REPORT,
  X_NAME,
  X_SCHEME,
  isOutside,
  idFromName,
  localName,
  toCode,
  toMeasure,
  type KeySpec,
  type SimpleClass,
  type SimpleFile,
  type SimpleFinancialInformation,
  type SimpleItem,
  type SimpleOrganization,
} from "./simple.js";

type Node = Record<string, unknown>;

/** Where a simple JSON item came from in the JSON-LD capsule. */
export interface Origin {
  /** Its @id. Simple JSON never holds one. */
  id?: string;
  /** Its @type, as the capsule writes it. */
  type?: string;
  /** Its place in the capsule's list of objects; -1 when it was written inside another object. */
  index: number;
}

/** What reading a JSON-LD capsule into simple JSON left out of the file, in the capsule's own terms. */
export interface JsonLdNotes {
  origin: WeakMap<object, Origin>;
  /** For an item: the properties the capsule gives it that this converter's key table has no key for, as written. */
  unread: WeakMap<object, string[]>;
  /** Objects in the capsule that were given no place in the file. */
  leftovers: Array<{ type: string; index: number }>;
}

export interface JsonLdToSimpleJsonResult {
  file: SimpleFile;
  notes: JsonLdNotes;
}

/**
 * Read a CIDS capsule (parsed JSON-LD) into simple JSON.
 * Reads the compacted form Common Approach tools write: a list of objects or an
 * `@graph`, with plain or prefixed keys (`hasName`, `cids:hasName`).
 *
 * What linked data spells out and simple JSON implies is dropped on the way:
 * every @id and @type, the second direction of each link, the Measure around
 * each number. Objects of a class the key table does not cover are counted in
 * the notes, not converted.
 */
export function jsonLdToSimple(capsule: unknown): JsonLdToSimpleJsonResult {
  const nodes = flatten(capsule);
  if (!nodes.length) throw new Error("The capsule is empty: expected a list of objects or an object with @graph.");

  const byId = new Map<string, Node>();
  for (const n of nodes) if (typeof n["@id"] === "string") byId.set(n["@id"], n);
  const position = new Map<Node, number>();
  nodes.forEach((n, i) => {
    if (!position.has(n)) position.set(n, i);
  });
  const indexOf = (n: Node) => position.get(n) ?? -1;
  /** Follow a link (an IRI, an {"@id"} object, or an embedded object) to the full object. */
  const resolve = (v: unknown): Node | undefined => {
    if (typeof v === "string") return byId.get(v);
    if (isNode(v)) {
      const id = v["@id"];
      if (Object.keys(v).some((k) => !k.startsWith("@"))) return v;
      return typeof id === "string" ? byId.get(id) : undefined;
    }
    return undefined;
  };
  const resolveAll = (v: unknown): Node[] => asArray(v).map(resolve).filter((n): n is Node => Boolean(n));
  /** The links in a value that lead nowhere in the capsule: things outside the file, kept as a code or a URL. */
  const outside = (v: unknown): string[] =>
    asArray(v)
      .filter((x) => !resolve(x))
      .map((x) => (typeof x === "string" ? x : isNode(x) ? idOf(x) : undefined))
      .filter((iri): iri is string => Boolean(iri) && isOutside(iri as string))
      .map(toCode);
  const ofType = (name: string) => nodes.filter((n) => isType(n, name));
  const byPosition = (list: Node[]) => [...list].sort((a, b) => indexOf(a) - indexOf(b));

  const orgNodes = ofType("Organization");
  if (!orgNodes.length) throw new Error("The capsule has no cids:Organization.");
  const single = orgNodes.length === 1;
  const allIndicators = ofType("Indicator");
  const allReports = ofType("IndicatorReport");

  interface Org {
    node: Node;
    item: SimpleItem;
    /** True when an object says it belongs to this organization, or says nothing and there is only one. */
    belongs: (n: Node) => boolean;
    pointsHere: (n: Node) => boolean;
    indicators: Node[];
    outcomes: Node[];
    programs: Node[];
  }
  interface Placed {
    item: SimpleItem;
    cls: SimpleClass;
    org: Org | undefined;
  }

  const origin = new WeakMap<object, Origin>();
  const unread = new WeakMap<object, string[]>();
  const placed = new Map<Node, Placed>();
  /** Read, but not an item of their own in the file (Common Form years). */
  const consumed = new Set<Node>();
  const created: Array<{ item: SimpleItem; cls: SimpleClass }> = [];
  const takenIds = new Set<string>();

  /** A new item for a capsule object, with its plain values copied over. */
  const make = (node: Node, cls: SimpleClass, org: Org | undefined): SimpleItem => {
    const item: SimpleItem = {};
    placed.set(node, { item, cls, org });
    created.push({ item, cls });
    origin.set(item, { id: idOf(node), type: typesOf(node)[0], index: indexOf(node) });
    for (const spec of KEY_TABLE[cls].keys) {
      if (spec.kind !== "text" && spec.kind !== "date") continue;
      const values = asArray(get(node, localName(spec.property)))
        .map(text)
        .filter((v): v is string => v !== undefined);
      if (values.length) item[spec.key] = spec.loose && values.length > 1 ? values : values[0];
    }
    // CIDS gives organizations and people no `hasName`, but capsules use it.
    if (cls === "Organization" || cls === "Person") {
      const name = text(get(node, "hasName"));
      if (name) item[X_NAME] = name;
    }
    const left = unreadKeys(node, cls);
    if (left.length) unread.set(item, left);
    return item;
  };

  /** The id that points to an item, made the first time something needs it. */
  const refTo = (node: Node): string => {
    const { item, cls } = placed.get(node) as Placed;
    if (typeof item.id === "string") return item.id;
    const named = [item.name, item.legalName, item[X_NAME], item.identifier, `${item.givenName ?? ""} ${item.familyName ?? ""}`]
      .map((v) => (typeof v === "string" ? idFromName(v) : ""))
      .find(Boolean);
    const tail = idFromName((idOf(node) ?? "").replace(/[/#]+$/, "").split(/[/#]/).pop() ?? "");
    const base = named || tail || idFromName(cls);
    let id = base;
    for (let n = 2; takenIds.has(id); n++) id = `${base}-${n}`;
    takenIds.add(id);
    item.id = id;
    return id;
  };

  /**
   * One capsule object as a link entry: the item itself the first time it is
   * used, its id after that. Nothing when it already sits in the file as
   * another kind of item.
   */
  const put = (node: Node, cls: SimpleClass, org: Org | undefined): SimpleItem | string | undefined => {
    const there = placed.get(node);
    if (there) return there.cls === cls ? refTo(node) : undefined;
    const item = make(node, cls, org);
    if (cls === "OrganizationID") fillOrganizationID(node, item, org);
    if (cls === "OrganizationProfile") {
      const contact = resolveAll(get(node, "hasPrimaryContact"))[0];
      const entry = contact ? put(contact, "Person", org) : outside(get(node, "hasPrimaryContact"))[0];
      if (entry !== undefined) item.primaryContact = entry;
    }
    return item;
  };
  /** A whole link: the capsule objects it reaches, then anything it names outside the capsule. */
  const putAll = (list: Node[], cls: SimpleClass, org: Org | undefined, raw?: unknown): Array<SimpleItem | string> => [
    ...unique(list)
      .map((n) => put(n, cls, org))
      .filter((e): e is SimpleItem | string => e !== undefined),
    ...(raw === undefined ? [] : outside(raw)),
  ];

  const fillOrganizationID = (node: Node, item: SimpleItem, org: Org | undefined) => {
    const issuer = asArray(get(node, "issuedBy"))[0];
    const issuerNode = resolve(issuer);
    // The issuer is often an entry of a code list (a corporate registry), not an
    // organization in the capsule. That is something outside the file: its URL.
    const isOrganization = issuerNode && (isType(issuerNode, "Organization") || !typesOf(issuerNode).length);
    const issuerIri = typeof issuer === "string" ? issuer : isNode(issuer) ? idOf(issuer) : undefined;
    const issuedBy = isOrganization
      ? put(issuerNode, "Organization", org)
      : issuerIri && isOutside(issuerIri)
        ? toCode(issuerIri)
        : undefined;
    if (issuedBy !== undefined) item.issuedBy = issuedBy;
    // CIDS has no field for the list an identifier comes from. A capsule can
    // only say "this is a US EIN" in the identifier's @id or its issuer.
    const hint = `${idOf(node) ?? ""} ${refs(get(node, "issuedBy")).join(" ")}`.replace(/[^a-z]+/gi, " ");
    if (typeof item.identifier === "string" && /\b(ein|irs)\b/i.test(hint)) item[X_SCHEME] = SCHEME_US_EIN;
  };

  /** A unit of measure: a code or URL, or its label when the capsule holds the unit itself. */
  const unitEntry = (raw: unknown): SimpleItem | string | undefined => {
    const first = asArray(raw)[0];
    const unit = resolve(first);
    if (!unit) return outside(first)[0];
    const iri = idOf(unit);
    if (iri && /unspecifiedUnit$/.test(iri)) return toCode(iri);
    const label = text(get(unit, "label")) ?? text(get(unit, "symbol"));
    if (label) return { label };
    return iri && isOutside(iri) ? toCode(iri) : undefined;
  };

  // ---- 1. Organizations ---------------------------------------------------------
  const orgs: Org[] = orgNodes.map((node) => {
    const orgId = idOf(node);
    const pointsHere = (n: Node) => orgId !== undefined && refs(get(n, "forOrganization")).includes(orgId);
    const belongs = (n: Node) => {
      const owners = refs(get(n, "forOrganization"));
      return owners.length ? orgId !== undefined && owners.includes(orgId) : single;
    };
    const org: Org = { node, item: {}, belongs, pointsHere, indicators: [], outcomes: [], programs: [] };
    org.item = make(node, "Organization", undefined);
    (placed.get(node) as Placed).org = org;
    return org;
  });

  // ---- 2. What sits on each organization -----------------------------------------
  /** Outcomes and indicators are always written on an organization; this adds one to it. */
  const addHome = (node: Node, cls: "Outcome" | "Indicator" | "Program", org: Org): void => {
    const key = cls === "Outcome" ? "outcomes" : cls === "Indicator" ? "indicators" : "programs";
    const entry = put(node, cls, org);
    if (entry === undefined) return;
    ((org.item[key] ??= []) as unknown[]).push(entry);
    if (typeof entry !== "string") org[key].push(node);
  };

  for (const org of orgs) {
    const n = org.node;
    const set = (key: string, entries: unknown[]) => {
      if (entries.length) org.item[key] = entries;
    };
    set("addresses", putAll(resolveAll(get(n, "hasAddress")), "Address", org, get(n, "hasAddress")));
    set(
      "organizationIDs",
      putAll(
        [...resolveAll(get(n, "hasID")), ...nodes.filter((x) => isType(x, "OrganizationID") && org.pointsHere(x))],
        "OrganizationID",
        org,
        get(n, "hasID"),
      ),
    );
    set("contacts", putAll(resolveAll(get(n, "hasContact")), "Person", org, get(n, "hasContact")));
    set(
      "organizationProfiles",
      putAll(
        [...resolveAll(get(n, "hasOrganizationProfile")), ...ofType("OrganizationProfile").filter(org.belongs)],
        "OrganizationProfile",
        org,
        get(n, "hasOrganizationProfile"),
      ),
    );

    const programs = byPosition(
      unique([...resolveAll(get(n, "hasProgram")), ...ofType("Program").filter(org.pointsHere), ...(single ? ofType("Program") : [])]),
    );
    for (const p of programs) addHome(p, "Program", org);
    set("programs", [...((org.item.programs as unknown[]) ?? []), ...outside(get(n, "hasProgram"))]);

    const outcomes = byPosition(
      unique([...resolveAll(get(n, "hasOutcome")).filter((x) => isType(x, "Outcome")), ...ofType("Outcome").filter(org.belongs)]),
    );
    for (const o of outcomes) addHome(o, "Outcome", org);
    set("outcomes", [...((org.item.outcomes as unknown[]) ?? []), ...outside(get(n, "hasOutcome"))]);

    const indicators = byPosition(
      unique([
        ...resolveAll(get(n, "hasIndicator")).filter((x) => isType(x, "Indicator")),
        ...allIndicators.filter(org.pointsHere),
        ...(single ? allIndicators : []),
      ]),
    );
    for (const i of indicators) addHome(i, "Indicator", org);
  }

  // ---- 3. Reports, inside their indicator -----------------------------------------
  const fillReport = (node: Node, item: SimpleItem, indicatorUnit: unknown) => {
    const measure = resolve(get(node, "value"));
    const value = text(measure ? get(measure, "hasNumericalValue") : get(node, "value"));
    if (value !== undefined) item.value = toMeasure(value);
    // A report uses its indicator's unit unless it states its own.
    const unit = unitEntry(measure ? (get(measure, "unit_of_measure") ?? get(node, "unit_of_measure")) : get(node, "unit_of_measure"));
    if (unit !== undefined && !(typeof unit === "string" && unit === indicatorUnit)) item.unitOfMeasure = unit;
  };
  const putReport = (node: Node, org: Org, indicatorUnit: unknown): SimpleItem | string | undefined => {
    const fresh = !placed.has(node);
    const entry = put(node, "IndicatorReport", org);
    if (fresh && entry !== undefined && typeof entry !== "string") fillReport(node, entry, indicatorUnit);
    return entry;
  };

  for (const org of orgs) {
    for (const ind of org.indicators) {
      const item = (placed.get(ind) as Placed).item;
      const unit = unitEntry(get(ind, "unit_of_measure"));
      if (unit !== undefined) item.unitOfMeasure = unit;
      const indId = idOf(ind);
      const reports = unique([
        ...resolveAll(get(ind, "hasIndicatorReport")).filter((r) => isType(r, "IndicatorReport")),
        ...allReports.filter((r) => indId !== undefined && refs(get(r, "forIndicator")).includes(indId)),
      ]);
      const entries = reports.map((r) => putReport(r, org, unit)).filter((e) => e !== undefined);
      if (entries.length) item.reports = entries;
    }
  }

  // ---- 4. Reports with no indicator --------------------------------------------------
  // A report cannot stand alone in simple JSON, so an indicator is made from
  // the report's own name and marked as made that way.
  for (const org of orgs) {
    const orphans = allReports
      .filter((r) => !placed.has(r) && org.belongs(r) && !resolveAll(get(r, "forIndicator")).some((n) => isType(n, "Indicator")))
      .map((r) => ({ r, name: oneLine(text(get(r, "hasName")) ?? idOf(r) ?? "unnamed report") }));
    orphans.sort((a, b) => a.name.localeCompare(b.name));
    const byName = new Map<string, SimpleItem>();
    for (const { r, name } of orphans) {
      let indicator = byName.get(name);
      if (!indicator) {
        indicator = { name, [X_FROM_REPORT]: true, reports: [] };
        byName.set(name, indicator);
        created.push({ item: indicator, cls: "Indicator" });
        ((org.item.indicators ??= []) as unknown[]).push(indicator);
      }
      (indicator.reports as unknown[]).push(putReport(r, org, undefined));
    }
    // Last, the indicators the organization names that are not in the capsule.
    const elsewhere = outside(get(org.node, "hasIndicator"));
    if (elsewhere.length) ((org.item.indicators ??= []) as unknown[]).push(...elsewhere);
  }

  // ---- 5. Outcomes named only by an indicator or a program still sit on the organization ----
  const measuredBy = new Map<Node, Node[]>();
  for (const org of orgs) {
    for (const ind of org.indicators) {
      for (const outcome of resolveAll(get(ind, "forOutcome")).filter((o) => isType(o, "Outcome"))) {
        if (!placed.has(outcome)) addHome(outcome, "Outcome", org);
        measuredBy.set(outcome, [...(measuredBy.get(outcome) ?? []), ind]);
      }
    }
  }
  const isPlacedAs = (n: Node, cls: SimpleClass) => placed.get(n)?.cls === cls;
  for (const org of orgs) {
    for (const program of org.programs) {
      const raw = get(program, "hasOutcome");
      const entries: string[] = [];
      for (const outcome of unique(resolveAll(raw))) {
        // An outcome named only by a program still sits on the organization.
        if (!placed.has(outcome)) addHome(outcome, "Outcome", org);
        if (isPlacedAs(outcome, "Outcome")) entries.push(refTo(outcome));
      }
      entries.push(...outside(raw));
      if (entries.length) (placed.get(program) as Placed).item.outcomes = entries;
    }
  }

  // ---- 6. Outcome → indicator, written once, on the outcome ---------------------------
  for (const org of orgs) {
    for (const outcome of org.outcomes) {
      const raw = get(outcome, "hasIndicator");
      const indicators = unique([...resolveAll(raw), ...(measuredBy.get(outcome) ?? [])]).filter((i) => isPlacedAs(i, "Indicator"));
      const entries = [...indicators.map(refTo), ...outside(raw)];
      if (entries.length) (placed.get(outcome) as Placed).item.indicators = entries;
    }
  }

  // ---- 7. Common Form financial years, kept in an x- field ---------------------------
  for (const org of orgs) {
    const years = unique([...resolveAll(get(org.node, "hasFinancialInformation")), ...(single ? ofType("FinancialInformation") : [])]);
    const entries: SimpleFinancialInformation[] = [];
    for (const year of years) {
      consumed.add(year);
      const entry: SimpleFinancialInformation = {};
      const date = text(get(year, "forYear"));
      if (date) entry.year = date;
      const figures = resolve(get(year, "hasFinancialIndicators"));
      if (figures) {
        consumed.add(figures);
        const amounts: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(figures)) {
          if (k.startsWith("@")) continue;
          // The naming rule, applied to the Common Form property: hasTotalRevenues → totalRevenues.
          const name = localName(k).replace(/^has(?=[A-Z])/, "");
          const amount = text(v);
          amounts[`${name.charAt(0).toLowerCase()}${name.slice(1)}`] = amount === undefined ? v : toMeasure(amount);
        }
        entry.financialIndicators = amounts;
      }
      entries.push(entry);
    }
    if (entries.length) org.item[X_FINANCIAL_INFORMATION] = entries;
  }

  // ---- 8. Tidy: keys in the table's order, and nothing empty ---------------------------
  for (const { item, cls } of created) {
    const entries = Object.entries(item);
    for (const k of Object.keys(item)) delete item[k];
    const keys = ["id", "type", ...KEY_TABLE[cls].keys.map((s) => s.key)];
    const rank = (k: string) => (keys.includes(k) ? keys.indexOf(k) : keys.length);
    entries.sort((a, b) => rank(a[0]) - rank(b[0]));
    for (const [k, v] of entries) {
      if (v === undefined || (Array.isArray(v) && !v.length)) continue;
      item[k] = v;
    }
  }

  const leftovers = nodes
    .filter((n) => !placed.has(n) && !consumed.has(n))
    .map((n) => ({ type: typesOf(n)[0] ?? "untyped object", index: indexOf(n) }));

  return {
    file: { format: SIMPLE_FORMAT, organizations: orgs.map((o) => o.item as SimpleOrganization) },
    notes: { origin, unread, leftovers },
  };
}

/** The properties of a capsule object that the key table has no key for, as the capsule writes them. */
function unreadKeys(node: Node, cls: SimpleClass): string[] {
  const known = new Set<string>(["forOrganization"]);
  for (const spec of KEY_TABLE[cls].keys) known.add(localName(spec.property));
  // A link written from the other end, such as forIndicator on a report.
  for (const other of Object.values(KEY_TABLE)) {
    for (const spec of other.keys as KeySpec[]) if (spec.target === cls && spec.inverse) known.add(localName(spec.inverse));
  }
  if (cls === "Organization") known.add("hasName").add("hasFinancialInformation");
  if (cls === "Person") known.add("hasName");
  return Object.keys(node)
    .filter((k) => !k.startsWith("@") && !known.has(localName(k)))
    .map(shortKey);
}

// ---- reading JSON-LD --------------------------------------------------------

function flatten(capsule: unknown): Node[] {
  if (Array.isArray(capsule)) return capsule.flatMap(flatten);
  if (!isNode(capsule)) return [];
  if (Array.isArray(capsule["@graph"])) return capsule["@graph"].flatMap(flatten);
  return [capsule];
}

const isNode = (v: unknown): v is Node => typeof v === "object" && v !== null && !Array.isArray(v);
const asArray = (v: unknown): unknown[] => (v == null ? [] : Array.isArray(v) ? v : [v]);
const unique = <T>(items: T[]): T[] => [...new Set(items)];
const idOf = (n: Node): string | undefined => (typeof n["@id"] === "string" ? n["@id"] : undefined);
const typesOf = (n: Node): string[] => asArray(n["@type"]).filter((t): t is string => typeof t === "string");
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
export const shortKey = (k: string) => k.replace(/^.*[#/]/, "");

/** True for "cids:Indicator", "Indicator" and the full IRI ending in "#Indicator". */
function isType(n: Node, name: string): boolean {
  return typesOf(n).some((t) => t === name || t.endsWith(`:${name}`) || t.endsWith(`#${name}`));
}

/** Read a property written as `key`, `prefix:key`, or a full IRI ending in the key. */
function get(n: Node, key: string): unknown {
  if (key in n) return n[key];
  for (const k of Object.keys(n)) {
    if (k.endsWith(`:${key}`) || k.endsWith(`#${key}`) || k.endsWith(`/${key}`)) return n[k];
  }
  return undefined;
}

/** A plain value: "x", 5, {"@value": "x"}, or the first of a list. */
function text(v: unknown): string | undefined {
  const first = Array.isArray(v) ? v[0] : v;
  const raw = isNode(first) ? first["@value"] : first;
  if (typeof raw === "number" && Number.isFinite(raw)) return String(raw);
  if (typeof raw !== "string") return undefined;
  return raw.trim() || undefined;
}

/** The IRIs a property points to. */
function refs(v: unknown): string[] {
  return asArray(v)
    .map((x) => (typeof x === "string" ? x : isNode(x) ? idOf(x) : undefined))
    .filter((x): x is string => Boolean(x));
}
