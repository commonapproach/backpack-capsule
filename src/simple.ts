/**
 * A capsule as simple JSON: CIDS impact data written as plain JSON, with no
 * linked data (format "cids-simple/0.1", a draft).
 *
 * The capsule itself is JSON-LD. It is what software already produces and
 * accepts, and it stays this package's default export. The simple JSON form
 * holds the same data. The package can read and write it, and it is also the
 * model every conversion passes through:
 *
 *   backpack markdown → simple JSON → capsule (JSON-LD)
 *   capsule (JSON-LD) → simple JSON → backpack markdown
 *
 * The rules of the format, in short:
 *
 *  1. A file is `{ format, organizations }`.
 *  2. Keys are CIDS property names in plain form (`legalName` for `hasLegalName`).
 *  3. Values are plain: text, numbers, dates. A measure is just a number.
 *  4. A link holds the item itself, or the id of an item written elsewhere in the file.
 *  5. Outcomes and indicators sit directly on their organization. Any other
 *     item sits where it is first used.
 *  6. An item has an `id` only when something else points to it. Ids are
 *     unique in the file and have no colon.
 *  7. A link is written once, from the "has" side.
 *  8. Things outside the file are codes or URLs. The colon is what marks them.
 *  9. An item states its `type` only when it is more specific than its place implies.
 * 10. Extra fields start with `x-`.
 *
 * This module holds the part of the format this converter reads and writes:
 * ten classes, in KEY_TABLE. The full key table is generated from cids.ttl and
 * sff.ttl; KEY_TABLE is a hand-checked subset of it and should be replaced by
 * the generated one. A key marked `derived` does not appear in the format's
 * design document: its name was worked out from the ontology with the naming
 * rule (drop has/for/is, lower-case the start, plural for a list).
 */

export const SIMPLE_FORMAT = "cids-simple/0.1";

// ---- the model -------------------------------------------------------------

/** Fields outside CIDS, kept so nothing is dropped. */
export type Extras = { [extra: `x-${string}`]: unknown };

/**
 * A link: the item itself, the id of an item written elsewhere in the file
 * (no colon), or a code or URL for something outside the file (has a colon).
 */
export type Link<T> = T | string;

export type SimpleAddress = Extras & {
  id?: string;
  streetAddress?: string;
  extendedAddress?: string;
  postOfficeBoxNumber?: string;
  addressLocality?: string;
  addressRegion?: string;
  postalCode?: string;
  addressCountry?: string;
};

export type SimpleOrganizationID = Extras & {
  id?: string;
  identifier?: string;
  issuedBy?: Link<SimpleOrganization>;
  /** The list the identifier comes from, such as "US-EIN". CIDS has no field for it yet. */
  "x-backpack:scheme"?: string;
};

export type SimplePerson = Extras & {
  id?: string;
  givenName?: string;
  familyName?: string;
  email?: string | string[];
  /** A name written with `hasName`, which CIDS does not define for this class. */
  "x-capsule:name"?: string;
};

export type SimpleOrganizationProfile = Extras & {
  id?: string;
  primaryContact?: Link<SimplePerson>;
};

export type SimpleUnitOfMeasure = Extras & { id?: string; label?: string };

export type SimpleReport = Extras & {
  id?: string;
  name?: string;
  comment?: string;
  /** A number. Text only when the value is not a plain number. */
  value?: number | string;
  /** A date such as 2025-01-01, or a date and time. `start` and `end` include both days. */
  start?: string;
  end?: string;
  /** Only when the report states a unit of its own; otherwise it uses its indicator's. */
  unitOfMeasure?: Link<SimpleUnitOfMeasure>;
};

export type SimpleIndicator = Extras & {
  id?: string;
  name?: string;
  description?: string;
  unit?: string;
  unitOfMeasure?: Link<SimpleUnitOfMeasure>;
  reports?: Link<SimpleReport>[];
  /** Set when a capsule held reports with no indicator: this indicator was made from the report's name. */
  "x-capsule:fromReport"?: boolean;
};

export type SimpleOutcome = Extras & {
  id?: string;
  name?: string;
  description?: string;
  /** Ids of indicators written on the organization. */
  indicators?: Link<SimpleIndicator>[];
};

export type SimpleProgram = Extras & {
  id?: string;
  name?: string;
  description?: string;
  /** Ids of outcomes written on the organization. */
  outcomes?: Link<SimpleOutcome>[];
};

/** One year of Common Form figures. Common Form is not in the CIDS ontology files, so it has no keys of its own yet. */
export interface SimpleFinancialInformation {
  /** The date the financial year ends (Common Form `forYear`). */
  year?: string;
  /** Common Form `FinancialIndicators`: `totalRevenues`, `totalExpenses`, … */
  financialIndicators?: Record<string, unknown>;
}

export type SimpleOrganization = Extras & {
  id?: string;
  legalName?: string;
  description?: string;
  purpose?: string | string[];
  webAddress?: string | string[];
  addresses?: Link<SimpleAddress>[];
  organizationIDs?: Link<SimpleOrganizationID>[];
  contacts?: Link<SimplePerson>[];
  organizationProfiles?: Link<SimpleOrganizationProfile>[];
  programs?: Link<SimpleProgram>[];
  outcomes?: Link<SimpleOutcome>[];
  indicators?: Link<SimpleIndicator>[];
  /** A name written with `hasName`, which CIDS does not define for this class. */
  "x-capsule:name"?: string;
  "x-cfo:financialInformation"?: SimpleFinancialInformation[];
};

export interface SimpleFile {
  format: string;
  organizations: SimpleOrganization[];
}

export type SimpleItem = Record<string, unknown>;

// ---- the key table ---------------------------------------------------------

export type SimpleClass =
  | "Organization"
  | "Address"
  | "OrganizationID"
  | "Person"
  | "OrganizationProfile"
  | "Program"
  | "Outcome"
  | "Indicator"
  | "IndicatorReport"
  | "UnitOfMeasure";

export interface KeySpec {
  /** The key in simple JSON. */
  key: string;
  /** The CIDS property behind it, prefixed as in the ontology files. */
  property: string;
  kind: "text" | "date" | "measure" | "link";
  /** A list (true) or one value. */
  many?: boolean;
  /** Text the ontology puts no limit on: one value or a list. */
  loose?: boolean;
  /** For a link: the class it points to. */
  target?: SimpleClass;
  /** For a link: the target is always written on its organization, so the link holds ids. */
  byId?: boolean;
  /** For a link: the property that says the same thing from the other end, when capsules write one. */
  inverse?: string;
  /** For a link: a JSON-LD capsule states it only from the other end (with `inverse`). */
  inverseOnly?: boolean;
  /** For a link: the property is functional in the ontology, so a JSON-LD capsule holds a list of one as one value. */
  compactOne?: boolean;
  /** For a date: the time a JSON-LD capsule adds when the value is a date with no time. */
  time?: string;
  /** The key is not shown in the format's design document; its name follows the naming rule. */
  derived?: boolean;
}

export interface ClassSpec {
  /** The class, prefixed as in the ontology files. */
  type: string;
  /** In a JSON-LD capsule, every item of this class also points to its organization with cids:forOrganization. */
  forOrganization?: boolean;
  keys: KeySpec[];
}

const text = (key: string, property: string, extra: Partial<KeySpec> = {}): KeySpec => ({ key, property, kind: "text", ...extra });
const link = (key: string, property: string, target: SimpleClass, extra: Partial<KeySpec> = {}): KeySpec => ({
  key,
  property,
  kind: "link",
  target,
  ...extra,
});

export const KEY_TABLE: Record<SimpleClass, ClassSpec> = {
  Organization: {
    type: "cids:Organization",
    keys: [
      text("legalName", "org:hasLegalName"),
      text("description", "cids:hasDescription", { derived: true }),
      text("purpose", "cids:hasPurpose", { loose: true, derived: true }),
      text("webAddress", "cids:hasWebAddress", { loose: true }),
      link("addresses", "cids:hasAddress", "Address", { many: true }),
      // Hand-picked name: the naming rule would give "ids".
      link("organizationIDs", "org:hasID", "OrganizationID", { many: true, compactOne: true, inverse: "cids:forOrganization" }),
      link("contacts", "cids:hasContact", "Person", { many: true, derived: true }),
      // A profile only points up to its organization, so it sits in a list named after its class.
      link("organizationProfiles", "sff:hasOrganizationProfile", "OrganizationProfile", {
        many: true,
        inverse: "cids:forOrganization",
        inverseOnly: true,
      }),
      link("programs", "cids:hasProgram", "Program", { many: true, inverse: "cids:forOrganization", derived: true }),
      link("outcomes", "cids:hasOutcome", "Outcome", { many: true, inverse: "cids:forOrganization" }),
      link("indicators", "cids:hasIndicator", "Indicator", { many: true, inverse: "cids:forOrganization" }),
    ],
  },
  Address: {
    type: "cids:Address",
    keys: [
      text("streetAddress", "cids:streetAddress"),
      text("extendedAddress", "cids:extendedAddress", { derived: true }),
      text("postOfficeBoxNumber", "cids:postOfficeBoxNumber", { derived: true }),
      text("addressLocality", "cids:addressLocality"),
      text("addressRegion", "cids:addressRegion"),
      text("postalCode", "cids:postalCode"),
      text("addressCountry", "cids:addressCountry"),
    ],
  },
  OrganizationID: {
    type: "org:OrganizationID",
    keys: [text("identifier", "org:hasIdentifier"), link("issuedBy", "org:issuedBy", "Organization")],
  },
  Person: {
    type: "cids:Person",
    keys: [
      text("givenName", "foaf:givenName"),
      text("familyName", "foaf:familyName"),
      text("email", "ic:hasEmail", { loose: true }),
    ],
  },
  OrganizationProfile: {
    type: "sff:OrganizationProfile",
    forOrganization: true,
    keys: [link("primaryContact", "sff:hasPrimaryContact", "Person")],
  },
  Program: {
    type: "cids:Program",
    keys: [
      text("name", "org:hasName", { derived: true }),
      text("description", "cids:hasDescription", { derived: true }),
      link("outcomes", "cids:hasOutcome", "Outcome", { many: true, byId: true, derived: true }),
    ],
  },
  Outcome: {
    type: "cids:Outcome",
    forOrganization: true,
    keys: [
      text("name", "org:hasName"),
      text("description", "cids:hasDescription"),
      link("indicators", "cids:hasIndicator", "Indicator", { many: true, byId: true, inverse: "cids:forOutcome" }),
    ],
  },
  Indicator: {
    type: "cids:Indicator",
    forOrganization: true,
    keys: [
      text("name", "org:hasName"),
      text("description", "cids:hasDescription"),
      // Hand-picked name.
      text("unit", "cids:unitDescription"),
      link("unitOfMeasure", "i72:unit_of_measure", "UnitOfMeasure"),
      // Hand-picked name.
      link("reports", "cids:hasIndicatorReport", "IndicatorReport", { many: true, inverse: "cids:forIndicator" }),
    ],
  },
  IndicatorReport: {
    type: "cids:IndicatorReport",
    forOrganization: true,
    keys: [
      text("name", "org:hasName"),
      text("comment", "cids:hasComment"),
      { key: "value", property: "i72:value", kind: "measure" },
      // Hand-picked names. `start` and `end` include both days.
      { key: "start", property: "prov:startedAtTime", kind: "date", time: "T00:00:00Z" },
      { key: "end", property: "prov:endedAtTime", kind: "date", time: "T23:59:59Z" },
      link("unitOfMeasure", "i72:unit_of_measure", "UnitOfMeasure", { derived: true }),
    ],
  },
  // Borrowed from ISO 21972, which CIDS gives no properties: a code, a URL, or an object with a label.
  UnitOfMeasure: {
    type: "i72:Unit_of_measure",
    keys: [text("label", "rdfs:label", { derived: true })],
  },
};

/** The spec for one key of a class. Throws on a key that is not in the table, so a typo fails loudly. */
export function keySpec(cls: SimpleClass, key: string): KeySpec {
  const spec = KEY_TABLE[cls].keys.find((k) => k.key === key);
  if (!spec) throw new Error(`No key "${key}" for ${cls} in the simple JSON key table.`);
  return spec;
}

/** "org:hasLegalName" → "hasLegalName". */
export const localName = (property: string): string => property.replace(/^.*[:#/]/, "");

// ---- extra fields this converter writes --------------------------------------
// Common Form has no keys of its own yet, and these names are this converter's
// choice until it does: the naming rule applied to the Common Form property.

/** On an organization: its Common Form financial years (cfo:hasFinancialInformation). */
export const X_FINANCIAL_INFORMATION = "x-cfo:financialInformation";
/** On an organization ID: the list the identifier comes from. The value for a US EIN is "US-EIN". */
export const X_SCHEME = "x-backpack:scheme";
export const SCHEME_US_EIN = "US-EIN";
/** Said in a report whenever a capsule is written as simple JSON with Common Form figures in it. */
export const COMMON_FORM_NOTE = `Common Form figures are in the field "${X_FINANCIAL_INFORMATION}". Common Form has no simple JSON keys yet, so that name is this tool's own.`;
/** On an organization or person read from a JSON-LD capsule: a name written with `hasName`. */
export const X_NAME = "x-capsule:name";
/** On an indicator read from a JSON-LD capsule: it stands in for reports that had no indicator. */
export const X_FROM_REPORT = "x-capsule:fromReport";

// ---- codes -----------------------------------------------------------------

/**
 * Prefixes for things outside the file. Anything else is written as a full URL,
 * which is always valid. The format also has `iris:`, `sdg:` and `codelist:`;
 * they are left out here until the URL each one stands for is confirmed
 * (sample capsules write code-list URLs in more than one shape).
 */
export const CODE_PREFIXES: Record<string, string> = {
  cids: "https://ontology.commonapproach.org/cids#",
};

/** Every code prefix the format has. A code with one of these that is not in CODE_PREFIXES cannot be turned into a URL here. */
const FORMAT_PREFIXES = ["cids", "iris", "sdg", "codelist"];

/** True for a code this converter cannot expand to the URL it stands for, such as "codelist:ProvinceTerritory#ON". */
export function isUnexpandedCode(ref: string): boolean {
  const prefix = ref.slice(0, Math.max(ref.indexOf(":"), 0));
  return FORMAT_PREFIXES.includes(prefix) && !(prefix in CODE_PREFIXES);
}

/** A URL as a code when it has a prefix ("https://ontology.commonapproach.org/cids#unspecifiedUnit" → "cids:unspecifiedUnit"); otherwise unchanged. */
export function toCode(url: string): string {
  for (const [prefix, namespace] of Object.entries(CODE_PREFIXES)) {
    if (url.startsWith(namespace) && url.length > namespace.length) return `${prefix}:${url.slice(namespace.length)}`;
  }
  return url;
}

/** A code as a full URL ("cids:unspecifiedUnit" → "https://ontology.commonapproach.org/cids#unspecifiedUnit"); a URL is returned unchanged. */
export function fromCode(code: string): string {
  const colon = code.indexOf(":");
  const namespace = colon > 0 ? CODE_PREFIXES[code.slice(0, colon)] : undefined;
  return namespace ? `${namespace}${code.slice(colon + 1)}` : code;
}

/** In a link, text with a colon is a code or a URL (outside the file); text with none is an id (inside it). */
export const isOutside = (ref: string): boolean => ref.includes(":");

// ---- values ----------------------------------------------------------------

const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;

/**
 * A measure as simple JSON holds it: a number when the text is a plain
 * decimal that a JSON number keeps exactly ("3914" → 3914, "12.50" → 12.5);
 * otherwise the text, unchanged ("about 40", or more digits than a number holds).
 */
export function toMeasure(value: string): number | string {
  const t = value.trim();
  if (!PLAIN_NUMBER.test(t)) return value;
  const n = Number(t);
  if (!Number.isFinite(n)) return value;
  const [, sign, whole, fraction = ""] = /^(-?)(\d+)(?:\.(\d+))?$/.exec(t) as RegExpExecArray;
  const w = whole.replace(/^0+(?=\d)/, "");
  const f = fraction.replace(/0+$/, "");
  return `${sign}${w}${f ? `.${f}` : ""}` === String(n) ? n : value;
}

/** A measure as text, for formats that hold numbers as strings. */
export const measureText = (value: number | string): string => (typeof value === "number" ? String(value) : value);

/** An id made from a name, in the style of the format's examples: "Reduce Waste" → "reduce-waste". */
export function idFromName(name: string): string {
  return name
    .normalize("NFKD")
    // Accents, so "Café" gives "cafe" and not "cafe-".
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export const isItem = (v: unknown): v is SimpleItem => typeof v === "object" && v !== null && !Array.isArray(v);

/** The values of a link or a loose text key, whether one value or a list was written. */
export const listOf = <T>(v: T | T[] | undefined | null): T[] => (v == null ? [] : Array.isArray(v) ? v : [v]);

/** The first value of a loose text key. */
export const firstText = (v: string | string[] | undefined): string | undefined => listOf(v)[0];

// ---- walking a file --------------------------------------------------------

export interface Visit {
  item: SimpleItem;
  cls: SimpleClass;
  /** Where the item sits, such as `organizations[0].indicators[2]`. */
  path: string;
  /** The organization the item sits in (the item itself, for an organization). */
  organization: SimpleItem;
}

/** Every item written in the file, in document order, with the class its place implies. */
export function walk(file: SimpleFile, visit: (v: Visit) => void): void {
  const seen = new Set<SimpleItem>();
  const go = (item: SimpleItem, cls: SimpleClass, path: string, organization: SimpleItem) => {
    if (seen.has(item)) return;
    seen.add(item);
    visit({ item, cls, path, organization });
    for (const spec of KEY_TABLE[cls].keys) {
      if (spec.kind !== "link" || !spec.target) continue;
      const value = item[spec.key];
      const many = Array.isArray(value);
      listOf(value).forEach((child, i) => {
        if (isItem(child)) go(child, spec.target as SimpleClass, `${path}.${spec.key}${many ? `[${i}]` : ""}`, organization);
      });
    }
  };
  (Array.isArray(file.organizations) ? file.organizations : []).forEach((org, i) => {
    if (isItem(org)) go(org, "Organization", `organizations[${i}]`, org);
  });
}

/** Each item that has an id, by that id. */
export function itemsById(file: SimpleFile): Map<string, Visit> {
  const byId = new Map<string, Visit>();
  walk(file, (v) => {
    if (typeof v.item.id === "string" && !byId.has(v.item.id)) byId.set(v.item.id, v);
  });
  return byId;
}

// ---- reading a file from another tool ---------------------------------------

/**
 * True when parsed JSON is a capsule in simple JSON and not a JSON-LD capsule: a
 * plain object with a `format` of "cids-simple/…", or with `organizations`
 * and no linked-data keys.
 */
export function isSimpleJson(value: unknown): boolean {
  if (!isItem(value) || "@context" in value || "@graph" in value || "@type" in value) return false;
  return (typeof value.format === "string" && value.format.startsWith("cids-simple/")) || Array.isArray(value.organizations);
}

export interface ReadSimpleJson {
  file: SimpleFile;
  /** Keys the file uses that this converter's key table does not cover, as `Class.key`. They are left where they are and not converted. */
  unknownKeys: string[];
  /** Problems the file can be read in spite of: a link to an id that is not in the file, or an item written where its id belongs. */
  problems: SimpleProblem[];
}

/** Problems that make a file unsafe to convert: a value of the wrong kind, or ids that cannot be told apart. */
const FATAL = new Set<SimpleProblem["code"]>(["shape", "value", "one-value", "list", "id", "duplicate-id", "wrong-kind"]);

/**
 * Take a parsed capsule in simple JSON from any tool. A key this converter does
 * not know is not an error: the format has more keys than the key table here
 * covers. A file that is not format 0.1, or that breaks the format's
 * rules, is refused with the reasons.
 */
export function readSimpleJson(input: unknown): ReadSimpleJson {
  if (!isItem(input)) throw new Error("A capsule in simple JSON is an object with `format` and `organizations`.");
  if (input.format !== SIMPLE_FORMAT) {
    throw new Error(
      input.format === undefined
        ? `The file has no \`format\`. A capsule in simple JSON starts with "format": "${SIMPLE_FORMAT}".`
        : `The file says its format is ${JSON.stringify(input.format)}. This tool reads "${SIMPLE_FORMAT}".`,
    );
  }
  const all = checkSimpleJson(input);
  const fatal = all.filter((p) => FATAL.has(p.code));
  if (fatal.length) {
    const shown = fatal.slice(0, 5).map((p) => `  ${p.path || "(file)"}: ${p.message}`);
    if (fatal.length > shown.length) shown.push(`  … and ${fatal.length - shown.length} more`);
    throw new Error(`The simple JSON capsule has ${fatal.length} problem(s), so it was not converted:\n${shown.join("\n")}`);
  }
  return {
    file: input as unknown as SimpleFile,
    unknownKeys: [...new Set(all.filter((p) => p.code === "unknown-key").map((p) => p.subject ?? p.path))],
    problems: all.filter((p) => p.code !== "unknown-key"),
  };
}

/** How many items of each class a file holds, in the order they first appear. */
export function countItems(file: SimpleFile): Map<SimpleClass, number> {
  const counts = new Map<SimpleClass, number>();
  walk(file, ({ cls }) => {
    // A unit of measure written as an object is part of its report, not an item to count.
    if (cls !== "UnitOfMeasure") counts.set(cls, (counts.get(cls) ?? 0) + 1);
  });
  return counts;
}

// ---- checking a file -------------------------------------------------------

export interface SimpleProblem {
  code:
    | "format"
    | "shape"
    | "unknown-key"
    | "value"
    | "one-value"
    | "list"
    | "id"
    | "duplicate-id"
    | "dangling-link"
    | "wrong-kind"
    | "placement";
  /** Where in the file, such as `organizations[0].indicators[2].reports[0].value`. */
  path: string;
  message: string;
  /** For an unknown key: the class and the key, such as `Outcome.themes`. */
  subject?: string;
}

const DATE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

/**
 * Check a capsule in simple JSON against the format's rules and this module's key
 * table. Returns the problems found; an empty list means the file is sound.
 *
 * The key table here covers ten classes, so a file from another tool can use
 * valid keys this check does not know. Those come back as "unknown-key".
 */
export function checkSimpleJson(file: unknown): SimpleProblem[] {
  const problems: SimpleProblem[] = [];
  const say = (code: SimpleProblem["code"], path: string, message: string, subject?: string) =>
    problems.push(subject ? { code, path, message, subject } : { code, path, message });

  if (!isItem(file)) {
    say("shape", "", "A capsule in simple JSON is an object with `format` and `organizations`.");
    return problems;
  }
  if (file.format !== SIMPLE_FORMAT) say("format", "format", `\`format\` must be "${SIMPLE_FORMAT}".`);
  for (const key of Object.keys(file)) {
    if (key !== "format" && key !== "organizations" && !key.startsWith("x-")) {
      say("unknown-key", key, `"${key}" is not a key of a capsule in simple JSON.`);
    }
  }
  if (!Array.isArray(file.organizations)) {
    say("shape", "organizations", "`organizations` must be a list.");
    return problems;
  }

  // First pass: every id, wherever it sits, so a link can point forward in the file.
  const ids = new Map<string, SimpleClass | undefined>();
  const collect = (value: unknown, cls: SimpleClass | undefined, path: string) => {
    if (Array.isArray(value)) return value.forEach((v, i) => collect(v, cls, `${path}[${i}]`));
    if (!isItem(value)) return;
    if ("id" in value) {
      const id = value.id;
      if (typeof id !== "string" || !id) say("id", `${path}.id`, "An id must be text.");
      else if (isOutside(id)) say("id", `${path}.id`, `The id "${id}" has a colon. A colon marks a code or a URL.`);
      else if (ids.has(id)) say("duplicate-id", `${path}.id`, `The id "${id}" is used more than once.`);
      else ids.set(id, cls);
    }
    for (const [key, child] of Object.entries(value)) {
      if (key.startsWith("x-")) continue;
      const spec = cls && KEY_TABLE[cls].keys.find((k) => k.key === key);
      collect(child, spec?.kind === "link" ? spec.target : undefined, `${path}.${key}`);
    }
  };
  collect(file.organizations, "Organization", "organizations");

  const checkItem = (item: SimpleItem, cls: SimpleClass, path: string) => {
    for (const [key, value] of Object.entries(item)) {
      const at = `${path}.${key}`;
      if (key.startsWith("x-") || key === "id") continue;
      if (key === "type") {
        if (typeof value !== "string" || !value) say("value", at, "`type` must be the name of a class.");
        continue;
      }
      const spec = KEY_TABLE[cls].keys.find((k) => k.key === key);
      if (!spec) {
        say("unknown-key", at, `"${key}" is not a key of ${cls} in this converter's key table.`, `${cls}.${key}`);
        continue;
      }
      if (spec.kind === "link") {
        if (spec.many && !Array.isArray(value)) say("list", at, `"${key}" holds a list.`);
        if (!spec.many && Array.isArray(value)) say("one-value", at, `"${key}" holds one value, not a list.`);
        listOf(value).forEach((entry, i) => checkLink(entry, spec, spec.many && Array.isArray(value) ? `${at}[${i}]` : at));
        continue;
      }
      if (Array.isArray(value)) {
        if (!spec.loose) say("one-value", at, `"${key}" holds one value, not a list.`);
        value.forEach((entry, i) => checkValue(entry, spec, `${at}[${i}]`));
      } else {
        checkValue(value, spec, at);
      }
    }
  };

  const checkValue = (value: unknown, spec: KeySpec, at: string) => {
    if (spec.kind === "measure") {
      const ok = (typeof value === "number" && Number.isFinite(value)) || (typeof value === "string" && value.trim() !== "");
      if (!ok) say("value", at, `"${spec.key}" must be a number, or text when the value is not a plain number.`);
    } else if (typeof value !== "string") {
      say("value", at, `"${spec.key}" must be text.`);
    } else if (spec.kind === "date" && !DATE.test(value)) {
      say("value", at, `"${spec.key}" must be a date such as 2025-01-01, or a date and time.`);
    }
  };

  const checkLink = (entry: unknown, spec: KeySpec, at: string) => {
    const target = spec.target as SimpleClass;
    if (isItem(entry)) {
      if (spec.byId) say("placement", at, `${target} items are written on their organization; "${spec.key}" holds their ids.`);
      checkItem(entry, target, at);
    } else if (typeof entry !== "string" || !entry) {
      say("value", at, `"${spec.key}" holds an item, an id, a code or a URL.`);
    } else if (!isOutside(entry)) {
      if (!ids.has(entry)) say("dangling-link", at, `No item in the file has the id "${entry}".`);
      else if (ids.get(entry) !== target) {
        say("wrong-kind", at, `"${entry}" is ${article(ids.get(entry))}, and "${spec.key}" points to ${article(target)}.`);
      }
    }
  };

  file.organizations.forEach((org, i) => {
    if (isItem(org)) checkItem(org, "Organization", `organizations[${i}]`);
    else say("shape", `organizations[${i}]`, "An organization must be an object.");
  });
  return problems;
}

const article = (cls: SimpleClass | undefined) => (cls ? `${/^[AEIOU]/.test(cls) ? "an" : "a"} ${cls}` : "an item of another kind");
