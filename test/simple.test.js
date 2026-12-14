// A capsule as simple JSON (plain JSON, no linked data) is the model every conversion passes
// through. These tests read it at each step:
//   backpack → simple JSON → JSON-LD capsule
//   JSON-LD capsule → simple JSON → backpack
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { convert, parseBackpack, toBackpack } from "../dist/index.js";
import { backpackToSimple } from "../dist/backpack-to-simple.js";
import { jsonLdToSimple } from "../dist/jsonld-to-simple.js";
import { KEY_TABLE, SIMPLE_FORMAT, checkSimpleJson, fromCode, idFromName, toCode, toMeasure, walk } from "../dist/simple.js";
import { simpleToBackpack } from "../dist/simple-to-backpack.js";
import { jsonLdKey, simpleToJsonLd } from "../dist/simple-to-jsonld.js";

const read = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const backpack = read("riverside-food-bank.md").replace(
  "- **Outcomes tracked**: <!-- Org to complete -->",
  "- **Outcomes tracked**: fewer skipped meals, lower household food costs",
);
const capsule = JSON.parse(read("northside-kitchen.jsonld"));
const codes = (problems) => problems.map((p) => p.code);

/** Every key used anywhere in a file. */
function keysOf(value, found = new Set()) {
  if (Array.isArray(value)) value.forEach((v) => keysOf(v, found));
  else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      found.add(k);
      keysOf(v, found);
    }
  }
  return found;
}

// ---- backpack → simple JSON ------------------------------------------------

test("a backpack is read into simple JSON: plain JSON, no linked data", () => {
  const { file } = backpackToSimple(backpack);
  assert.equal(file.format, "cids-simple/0.1");
  assert.equal(file.format, SIMPLE_FORMAT);
  assert.deepEqual(checkSimpleJson(file), []);

  const [org] = file.organizations;
  assert.equal(org.legalName, "Riverside Food Bank");
  assert.match(org.purpose, /^End hunger in the Miami Valley/);
  assert.equal(org.webAddress, "https://rfb.example.org");

  // No @id, @type or @context, no `has…`/`for…` property names, and no minted address anywhere.
  const keys = [...keysOf(file)];
  assert.deepEqual(keys.filter((k) => k.startsWith("@") || /^(has|for)[A-Z]/.test(k)), []);
  assert.ok(!JSON.stringify(file).includes("rfb.example.org/"), "nothing is given a URL of its own");
});

test("metrics become indicators that hold their reports, with numbers and plain dates", () => {
  const [org] = backpackToSimple(backpack).file.organizations;
  // "meals distributed" appears for two years: one indicator, two reports inside it.
  assert.deepEqual(org.indicators, [
    {
      name: "meals distributed",
      description: "Meals handed out at our two pantry sites, counted at checkout.",
      unit: "meals",
      reports: [
        { name: "Riverside Food Bank - FY2024 - meals distributed", value: 48000, start: "2023-07-01", end: "2024-06-30" },
        { name: "Riverside Food Bank - FY2023 - meals distributed", value: 41500, start: "2022-07-01", end: "2023-06-30" },
      ],
    },
    {
      name: "households served",
      unit: "households",
      reports: [{ name: "Riverside Food Bank - FY2024 - households served", value: 3200, start: "2023-07-01", end: "2024-06-30" }],
    },
  ]);
});

test("an item has an id only when something points to it", () => {
  const [org] = backpackToSimple(backpack).file.organizations;
  // A program points to its outcomes, which sit on the organization.
  assert.deepEqual(org.outcomes, [
    { id: "fewer-skipped-meals", name: "fewer skipped meals" },
    { id: "lower-household-food-costs", name: "lower household food costs" },
  ]);
  assert.deepEqual(org.programs, [
    {
      name: "Pantry Network",
      description: "Two walk-in pantry sites open five days a week.",
      outcomes: ["fewer-skipped-meals", "lower-household-food-costs"],
    },
  ]);
  // Nothing points to the organization, its indicators or its reports.
  const withId = [];
  walk(backpackToSimple(backpack).file, ({ item, cls }) => item.id !== undefined && withId.push(cls));
  assert.deepEqual(withId, ["Outcome", "Outcome"]);
});

test("what CIDS has no key for is kept in x- fields", () => {
  const [org] = backpackToSimple(backpack).file.organizations;
  // The EIN is an organization ID; the list it comes from has no CIDS field yet.
  assert.deepEqual(org.organizationIDs, [{ identifier: "12-3456789", "x-backpack:scheme": "US-EIN" }]);
  // Common Form is not in the CIDS ontology files. Amounts are numbers.
  assert.deepEqual(org["x-cfo:financialInformation"], [
    { year: "2024-06-30", financialIndicators: { totalRevenues: 1250000, totalExpenses: 1180400 } },
  ]);
  assert.equal(backpackToSimple(backpack, { commonForm: false }).file.organizations[0]["x-cfo:financialInformation"], undefined);
});

test("the same outcome under two programs is written once", () => {
  const two = backpack.replace(
    "## Financials",
    "### Mobile Pantry\n\n- **Description**: A truck route.\n- **Outcomes tracked**: Fewer skipped meals; rides, saved\n\n## Financials",
  );
  const { file } = backpackToSimple(two);
  const [org] = file.organizations;
  assert.deepEqual(org.outcomes.map((o) => o.id), ["fewer-skipped-meals", "lower-household-food-costs", "rides-saved"]);
  assert.deepEqual(org.programs[1].outcomes, ["fewer-skipped-meals", "rides-saved"]);
  assert.deepEqual(checkSimpleJson(file), []);
});

test("a metric with no unit has none in simple JSON; the JSON-LD writer fills it in and says so", () => {
  const md = backpack.replace("    unit: households\n", "");
  const simple = backpackToSimple(md);
  assert.equal(simple.file.organizations[0].indicators[1].unit, undefined);
  assert.ok(simple.report.warnings.includes('Metric "households served" has no unit.'));

  const { capsule: jsonld, report } = convert(md);
  const indicator = jsonld.find((n) => n.hasName === "households served");
  assert.equal(indicator.unitDescription, "unspecified");
  assert.ok(report.warnings.includes('Metric "households served" has no unit; wrote unitDescription "unspecified".'));
  assert.ok(!report.warnings.includes('Metric "households served" has no unit.'));
});

// ---- simple JSON → JSON-LD -------------------------------------------------

test("convert() is the two steps in a row", () => {
  const { file, report } = backpackToSimple(backpack);
  const written = simpleToJsonLd(file, { unitWhenMissing: "unspecified" });
  const whole = convert(backpack);
  assert.deepEqual(whole.capsule, written.capsule);
  assert.deepEqual(whole.report, report);
  assert.deepEqual(written.notWritten, []);
});

test("the JSON-LD writer adds what linked data needs: ids, types, both link directions, measures, times", () => {
  const { capsule: nodes } = simpleToJsonLd(backpackToSimple(backpack).file);
  const one = (type, name) => nodes.find((n) => [n["@type"]].flat().includes(type) && (!name || n.hasName === name));
  const org = one("cids:Organization");
  const indicator = one("cids:Indicator", "meals distributed");
  const report = one("cids:IndicatorReport", "Riverside Food Bank - FY2024 - meals distributed");
  const outcome = one("cids:Outcome", "fewer skipped meals");

  assert.equal(org["@id"], "https://rfb.example.org/Organization/riversidefoodbank");
  assert.equal(indicator["@id"], "https://rfb.example.org/Indicator/mealsdistributed");
  // One link in the file, two statements in the capsule.
  assert.ok(org.hasIndicator.includes(indicator["@id"]));
  assert.equal(indicator.forOrganization, org["@id"]);
  assert.ok(indicator.hasIndicatorReport.includes(report["@id"]));
  assert.equal(report.forIndicator, indicator["@id"]);
  assert.equal(report.forOrganization, org["@id"]);
  assert.equal(outcome.forOrganization, org["@id"]);
  // An id in the file becomes the @id of the item it names.
  assert.deepEqual(one("cids:Program").hasOutcome, [outcome["@id"], one("cids:Outcome", "lower household food costs")["@id"]]);
  // 48000 becomes a Measure holding "48000"; a date gains a time, and both days are included.
  assert.deepEqual(report.value, { "@type": "i72:Measure", hasNumericalValue: "48000" });
  assert.equal(report.startedAtTime, "2023-07-01T00:00:00Z");
  assert.equal(report.endedAtTime, "2024-06-30T23:59:59Z");
});

test("the writer needs a base for ids, and takes it from the organization or the options", () => {
  const file = { format: SIMPLE_FORMAT, organizations: [{ legalName: "No Website Org", indicators: [{ name: "Meals" }] }] };
  assert.throws(() => simpleToJsonLd(file), /no web address to build IDs on/);
  const { capsule: nodes } = simpleToJsonLd(file, { base: "https://data.example/" });
  assert.deepEqual(nodes.map((n) => n["@id"]), ["https://data.example/Organization/nowebsiteorg", "https://data.example/Indicator/meals"]);
});

test("every property the JSON-LD writer uses is defined by the bundled CIDS context", () => {
  // A JSON-LD reader drops a term its context does not define, without an error.
  const context = JSON.parse(readFileSync(new URL("../vendor/cids/cidsContext.jsonld", import.meta.url), "utf8"))["@context"];
  const check = (name) => {
    if (!name.includes(":")) return assert.ok(name in context, `${name} is not a term of the CIDS context`);
    assert.ok(name.split(":")[0] in context, `the prefix of ${name} is not in the CIDS context`);
  };
  for (const spec of Object.values(KEY_TABLE)) {
    check(spec.type);
    for (const key of spec.keys) {
      check(jsonLdKey(key.property));
      if (key.inverse) check(jsonLdKey(key.inverse));
    }
  }
  for (const term of ["forOrganization", "forIndicator", "forOutcome", "hasName", "hasNumericalValue"]) check(term);
});

// ---- JSON-LD → simple JSON -------------------------------------------------

test("a capsule is read into simple JSON", () => {
  const { file, notes } = jsonLdToSimple(capsule);
  assert.deepEqual(checkSimpleJson(file), []);
  assert.deepEqual(file.organizations.map((o) => o.legalName), ["Northside Community Kitchen", "A Made-up Funder"]);
  const [org] = file.organizations;

  // Items sit where they are used, with no @id and no link back up.
  assert.deepEqual(org.addresses, [
    { streetAddress: "12 Example Street", addressLocality: "Hamilton", addressRegion: "ON", postalCode: "A1A 1A1", addressCountry: "Canada" },
  ]);
  // The capsule links this ID from the ID's side only; the file has one direction.
  assert.deepEqual(org.organizationIDs, [
    { identifier: "BN000000000", issuedBy: "https://codelist.commonapproach.org/CanadianCorporateRegistries#on" },
  ]);
  assert.deepEqual(org.organizationProfiles, [
    { primaryContact: { givenName: "Sample", familyName: "Contact", email: "hello@northsidekitchen.example" } },
  ]);

  // hasIndicator on one outcome and forOutcome on an indicator are the same kind of link: both end up on the outcome.
  assert.deepEqual(org.outcomes, [
    { name: "Improve food security", description: "Neighbours have reliable access to healthy meals.", indicators: ["meals-served"] },
    { name: "Build kitchen skills", indicators: ["training-graduates"] },
  ]);
  assert.deepEqual(org.indicators.map((i) => [i.id, i.name, i.unit, (i.reports ?? []).length]), [
    ["meals-served", "Meals served", "meals", 2],
    ["training-graduates", "Training graduates", "people", 1],
    [undefined, "Volunteer hours", "hours", 0],
  ]);
  // "21400" in a Measure object becomes the number; a date and time is kept as written.
  assert.deepEqual(org.indicators[0].reports[1], {
    name: "Northside Community Kitchen - 2025 - Meals served",
    comment: "Includes the new Saturday service.",
    value: 21400,
    start: "2025-01-01T00:00:00-05:00",
    end: "2025-12-31T23:59:00-05:00",
  });

  // A class the key table does not cover is counted, not converted.
  assert.deepEqual(notes.leftovers, [{ type: "cids:Theme", index: 4 }]);
  // The @id is not in the file; it is kept beside it for the report.
  assert.equal(notes.origin.get(org).id, "https://northsidekitchen.example/Organization/northsidecommunitykitchen");
  assert.ok(![...keysOf(file)].some((k) => k.startsWith("@")));
});

test("toBackpack() is the two steps in a row, and simple JSON needs nothing else", () => {
  const { file, notes } = jsonLdToSimple(capsule);
  const whole = toBackpack(capsule);
  assert.deepEqual(simpleToBackpack(file, { source: notes }), whole);
  // Without the notes from the capsule the markdown is the same; only the report has less to say.
  const alone = simpleToBackpack(JSON.parse(JSON.stringify(file)));
  assert.equal(alone.markdown, whole.markdown);
  assert.ok(alone.report.notCarried.includes("Capsule content with no backpack field, or belonging to the other organizations: 1 sff:OrganizationProfile"));
  assert.ok(whole.report.notCarried.includes("Capsule content with no backpack field, or belonging to the other organizations: 1 cids:Theme, 1 sff:OrganizationProfile"));
  // An organization can be chosen by its id in the file, as well as by name.
  file.organizations[1].id = "funder";
  assert.equal(parseBackpack(simpleToBackpack(file, { organization: "funder" }).markdown).frontmatter.name, "A Made-up Funder");
});

test("ids are made from names, are unique, and exist only where something points", () => {
  const two = [
    { "@type": "cids:Organization", "@id": "urn:o", hasLegalName: "Org" },
    { "@type": "cids:Outcome", "@id": "urn:o1", hasName: "Better health", hasIndicator: ["urn:i1"] },
    { "@type": "cids:Outcome", "@id": "urn:o2", hasName: "Better health!", hasIndicator: ["urn:i2", "https://elsewhere.example/Indicator/x"] },
    { "@type": "cids:Indicator", "@id": "urn:i1", hasName: "Visits" },
    { "@type": "cids:Indicator", "@id": "urn:i2", hasName: "Visits" },
    { "@type": "cids:Indicator", "@id": "urn:i3", hasName: "Visits" },
    { "@type": "cids:Program", "@id": "urn:p", hasName: "Clinic", hasOutcome: ["urn:o2"] },
  ];
  const { file } = jsonLdToSimple(two);
  const [org] = file.organizations;
  assert.deepEqual(org.indicators.map((i) => i.id), ["visits", "visits-2", undefined]);
  // Only the outcome a program points to needs an id.
  assert.deepEqual(org.outcomes.map((o) => o.id), [undefined, "better-health"]);
  // An indicator that is not in the capsule is outside the file: its URL, with the colon that marks it.
  assert.deepEqual(org.outcomes[1].indicators, ["visits-2", "https://elsewhere.example/Indicator/x"]);
  assert.deepEqual(org.programs[0].outcomes, ["better-health"]);
  assert.deepEqual(checkSimpleJson(file), []);
});

test("a report with no indicator gets a stand-in indicator, marked as one", () => {
  const orphan = [
    { "@type": "cids:Organization", "@id": "urn:o", hasLegalName: "Org" },
    { "@type": "cids:IndicatorReport", "@id": "urn:r1", hasName: "People housed", value: { "@type": "i72:Measure", hasNumericalValue: "12" }, startedAtTime: "2024-01-01", endedAtTime: "2024-12-31" },
    { "@type": "cids:IndicatorReport", "@id": "urn:r2", hasName: "People housed", value: { "@type": "i72:Measure", hasNumericalValue: "9" }, startedAtTime: "2023-01-01", endedAtTime: "2023-12-31" },
  ];
  const { file } = jsonLdToSimple(orphan);
  assert.deepEqual(checkSimpleJson(file), []);
  assert.deepEqual(file.organizations[0].indicators, [
    {
      name: "People housed",
      reports: [
        { name: "People housed", value: 12, start: "2024-01-01", end: "2024-12-31" },
        { name: "People housed", value: 9, start: "2023-01-01", end: "2023-12-31" },
      ],
      "x-capsule:fromReport": true,
    },
  ]);
  const { markdown, report } = toBackpack(orphan);
  assert.deepEqual(parseBackpack(markdown).metrics.map((m) => [m.metric, m.value, m.year]), [["People housed", 12, 2024], ["People housed", 9, 2023]]);
  assert.ok(report.warnings.some((w) => w.startsWith("2 report(s) are not linked to an indicator")));
  assert.equal(report.counts.indicators, 0);
});

test("an identifier is a US EIN by its shape, or when the capsule says so", () => {
  const withId = (id) => [{ "@type": "cids:Organization", "@id": "urn:o", hasLegalName: "Org", hasID: id["@id"] }, id];
  const nine = { "@type": "org:OrganizationID", "@id": "https://org.example/OrganizationID/ein123456789", hasIdentifier: "123456789" };
  assert.deepEqual(jsonLdToSimple(withId(nine)).file.organizations[0].organizationIDs, [{ identifier: "123456789", "x-backpack:scheme": "US-EIN" }]);
  assert.equal(parseBackpack(toBackpack(withId(nine)).markdown).frontmatter.ein, "12-3456789");
  // Nine digits with nothing to say what they are stay as they are.
  const bare = { ...nine, "@id": "https://org.example/OrganizationID/1" };
  assert.deepEqual(jsonLdToSimple(withId(bare)).file.organizations[0].organizationIDs, [{ identifier: "123456789" }]);
  assert.equal(parseBackpack(toBackpack(withId(bare)).markdown).frontmatter.ein, undefined);
});

// ---- simple JSON ⇄ JSON-LD -------------------------------------------------

/** A made-up file that uses every key in the key table. */
const everyKey = {
  format: "cids-simple/0.1",
  organizations: [
    {
      legalName: "Northside Community Kitchen",
      description: "A made-up community kitchen.",
      purpose: ["Cook together.", "Eat together."],
      webAddress: "https://northsidekitchen.example",
      addresses: [
        {
          streetAddress: "12 Example Street",
          extendedAddress: "Unit 3",
          postOfficeBoxNumber: "PO Box 9",
          addressLocality: "Hamilton",
          addressRegion: "ON",
          postalCode: "A1A 1A1",
          addressCountry: "Canada",
        },
      ],
      organizationIDs: [
        { identifier: "BN000000000", issuedBy: "a-made-up-registry" },
        { identifier: "12-3456789", issuedBy: "https://registry.example/us", "x-backpack:scheme": "US-EIN" },
      ],
      contacts: [{ givenName: "Sample", familyName: "Contact", email: ["hello@northsidekitchen.example", "info@northsidekitchen.example"] }],
      organizationProfiles: [{ primaryContact: { givenName: "Second", familyName: "Contact", email: "second@northsidekitchen.example" } }],
      programs: [{ name: "Community Lunch", description: "A hot lunch, five days a week.", outcomes: ["improve-food-security"] }],
      outcomes: [
        { id: "improve-food-security", name: "Improve food security", description: "Reliable access to healthy meals.", indicators: ["meals-served"] },
        { name: "Build kitchen skills" },
      ],
      indicators: [
        {
          id: "meals-served",
          name: "Meals served",
          description: "Meals plated at the kitchen, counted daily.",
          unit: "meals",
          unitOfMeasure: "cids:unspecifiedUnit",
          reports: [
            { name: "2025", comment: "Includes Saturdays.", value: 21400, start: "2025-01-01T00:00:00-05:00", end: "2025-12-31T23:59:00-05:00" },
            { name: "2024", value: "about 18,000", start: "2024-01-01T00:00:00-05:00", end: "2024-12-31T23:59:00-05:00", unitOfMeasure: { label: "plates" } },
          ],
        },
        { name: "Volunteer hours" },
      ],
      "x-cfo:financialInformation": [
        { year: "2025-12-31", financialIndicators: { totalRevenues: 310000.5, totalExpenses: 298000, totalAssets: 45000 } },
      ],
    },
    { id: "a-made-up-registry", legalName: "A Made-up Registry" },
  ],
};

test("the made-up file with every key is sound, and uses every key in the table", () => {
  assert.deepEqual(checkSimpleJson(everyKey), []);
  const used = new Set();
  walk(everyKey, ({ item, cls }) => Object.keys(item).forEach((k) => used.add(`${cls}.${k}`)));
  // A unit of measure written as an object, not a code, is the one item `walk` reports that has no id to find.
  for (const [cls, spec] of Object.entries(KEY_TABLE)) {
    for (const key of spec.keys) assert.ok(used.has(`${cls}.${key.key}`), `${cls}.${key.key} is not used in the test file`);
  }
});

test("simple JSON → JSON-LD → simple JSON gives the same file", () => {
  const { capsule: jsonld, notWritten } = simpleToJsonLd(everyKey);
  assert.deepEqual(notWritten, []);
  assert.deepEqual(jsonLdToSimple(jsonld).file, everyKey);
  // The same in the other layout.
  assert.deepEqual(jsonLdToSimple(simpleToJsonLd(everyKey, { format: "graph" }).capsule).file, everyKey);
  // A code becomes a full URL in the capsule, and a code again in the file.
  const indicator = jsonld.find((n) => n["@type"] === "cids:Indicator" && n.hasName === "Meals served");
  assert.equal(indicator.unit_of_measure, "https://ontology.commonapproach.org/cids#unspecifiedUnit");
  assert.equal(toCode(indicator.unit_of_measure), "cids:unspecifiedUnit");
  assert.equal(fromCode("cids:unspecifiedUnit"), indicator.unit_of_measure);
  assert.equal(toCode("https://registry.example/us"), "https://registry.example/us");
  // An id that points to another organization becomes that organization's @id.
  const id = jsonld.find((n) => n.hasIdentifier === "BN000000000");
  assert.equal(id.issuedBy, jsonld.find((n) => n.hasLegalName === "A Made-up Registry")["@id"]);
});

test("the fixtures survive the same trip", () => {
  const simple = backpackToSimple(backpack).file;
  const back = jsonLdToSimple(simpleToJsonLd(simple).capsule).file;
  // The capsule holds a date and time where the file held a date; nothing else changes.
  walk(back, ({ item }) => {
    for (const key of ["start", "end"]) if (typeof item[key] === "string") item[key] = item[key].slice(0, 10);
  });
  assert.deepEqual(back, simple);

  const fromCapsule = jsonLdToSimple(capsule).file;
  assert.deepEqual(jsonLdToSimple(simpleToJsonLd(fromCapsule, { base: "https://northsidekitchen.example" }).capsule).file, fromCapsule);
});

// ---- values ----------------------------------------------------------------

test("a measure is a number when a number holds it exactly, and text otherwise", () => {
  assert.equal(toMeasure("3914"), 3914);
  assert.equal(toMeasure("-12.5"), -12.5);
  // The same number, written with fewer digits.
  assert.equal(toMeasure("12.50"), 12.5);
  assert.equal(toMeasure("92.00"), 92);
  assert.equal(toMeasure("0.760"), 0.76);
  assert.equal(toMeasure("007"), 7);
  // Not a plain number, or more digits than a number keeps: the text, unchanged.
  for (const text of ["about 40", "3,914", "1e3", "12345678901234567890.123", "0.1234567890123456789", ""]) {
    assert.equal(toMeasure(text), text);
  }
});

test("numbers come out of both directions as numbers, and long ones keep every digit", () => {
  const md = backpack
    .replace("value: 3200\n", 'value: "3,200.50"\n')
    .replace("value: 41500\n", 'value: "12345678901234567890.123"\n')
    .replace("- **Expenses**: $1,180,400", "- **Expenses**: $1,180,400.50");
  const [org] = backpackToSimple(md).file.organizations;
  assert.equal(org.indicators[1].reports[0].value, 3200.5);
  assert.equal(org.indicators[0].reports[1].value, "12345678901234567890.123");
  assert.equal(org["x-cfo:financialInformation"][0].financialIndicators.totalExpenses, 1180400.5);

  const { capsule: jsonld } = convert(md);
  const values = jsonld.filter((n) => n["@type"] === "cids:IndicatorReport").map((n) => n.value.hasNumericalValue);
  assert.deepEqual(values, ["48000", "12345678901234567890.123", "3200.5"]);
  const figures = jsonld.find((n) => n["@type"] === "cfo:FinancialInformation")["cfo:hasFinancialIndicators"];
  assert.deepEqual(figures["cfo:hasTotalExpenses"], { "@value": "1180400.5", "@type": "xsd:decimal" });

  const { markdown } = toBackpack(jsonld);
  // Every digit is in the backpack's text (YAML reads so long a number as a rounded one).
  assert.ok(markdown.includes("value: 12345678901234567890.123\n"));
  assert.ok(markdown.includes("value: 3200.5\n"));
  const again = parseBackpack(markdown);
  // Money is written with two digits of cents.
  assert.equal(again.financials.expenses, "$1,180,400.50");
});

test("idFromName", () => {
  assert.equal(idFromName("Reduce Waste"), "reduce-waste");
  assert.equal(idFromName("  Women (Cisgender and Transgender)  "), "women-cisgender-and-transgender");
  assert.equal(idFromName("Café: “Élan”"), "cafe-elan");
  assert.ok(!idFromName("a:b").includes(":"));
});

// ---- checking a file ---------------------------------------------------------

const small = () => ({
  format: "cids-simple/0.1",
  organizations: [
    {
      legalName: "Northside Community Kitchen",
      programs: [{ name: "Community Lunch", outcomes: ["food-security"] }],
      outcomes: [{ id: "food-security", name: "Improve food security", indicators: ["meals-served"] }],
      indicators: [
        { id: "meals-served", name: "Meals served", unit: "meals", reports: [{ value: 21400, start: "2025-01-01", end: "2025-12-31" }] },
      ],
    },
  ],
});
const broken = (change) => {
  const file = small();
  change(file, file.organizations[0]);
  return checkSimpleJson(file);
};

test("the smallest file is sound", () => {
  assert.deepEqual(checkSimpleJson(small()), []);
  assert.deepEqual(checkSimpleJson({ format: "cids-simple/0.1", organizations: [] }), []);
  // Extra fields are fine anywhere, as long as they start with x-.
  assert.deepEqual(broken((file, org) => ((file["x-acme:exported"] = "2026-01-01"), (org.indicators[0]["x-acme:internalId"] = "H-204"))), []);
  // A code or a URL stands for something outside the file, so it is not looked up.
  assert.deepEqual(broken((_, org) => org.outcomes[0].indicators.push("https://elsewhere.example/Indicator/x")), []);
});

test("broken files are rejected", () => {
  assert.deepEqual(codes(checkSimpleJson(null)), ["shape"]);
  assert.deepEqual(codes(checkSimpleJson({ organizations: [] })), ["format"]);
  assert.deepEqual(codes(checkSimpleJson({ format: "cids-simple/9.9", organizations: [] })), ["format"]);
  assert.deepEqual(codes(checkSimpleJson({ format: "cids-simple/0.1", organizations: {} })), ["shape"]);
  assert.deepEqual(codes(checkSimpleJson({ format: "cids-simple/0.1", organizations: ["Northside"] })), ["shape"]);
  assert.deepEqual(codes(checkSimpleJson({ format: "cids-simple/0.1", organizations: [], indicators: [] })), ["unknown-key"]);

  // A key that is not in the key table. Linked-data keys are not keys of the format.
  assert.deepEqual(codes(broken((_, org) => (org.legalname = "typo"))), ["unknown-key"]);
  assert.deepEqual(codes(broken((_, org) => (org["@id"] = "https://northside.example/"))), ["unknown-key"]);
  // A link is written once: an item never repeats the link back to the item it sits in.
  assert.deepEqual(codes(broken((_, org) => (org.indicators[0].forOrganization = "northside"))), ["unknown-key"]);

  // Ids: unique in the file, and no colon.
  assert.deepEqual(codes(broken((_, org) => org.indicators.push({ id: "meals-served", name: "Meals served again" }))), ["duplicate-id"]);
  // An id is unique across the whole file, whatever kind of item has it.
  assert.ok(codes(broken((_, org) => (org.id = "meals-served"))).includes("duplicate-id"));
  assert.deepEqual(codes(broken((_, org) => org.indicators.push({ id: "urn:x", name: "X" }))), ["id"]);
  assert.deepEqual(codes(broken((_, org) => org.indicators.push({ id: 7, name: "X" }))), ["id"]);

  // A link to nothing, and a link to the wrong kind of item.
  assert.deepEqual(codes(broken((_, org) => (org.outcomes[0].indicators = ["meals-severed"]))), ["dangling-link"]);
  const wrong = broken((_, org) => (org.programs[0].outcomes = ["meals-served"]));
  assert.deepEqual(codes(wrong), ["wrong-kind"]);
  assert.equal(wrong[0].path, "organizations[0].programs[0].outcomes[0]");
  assert.match(wrong[0].message, /"meals-served" is an Indicator, and "outcomes" points to an Outcome/);
  // Outcomes and indicators are written on the organization; other items point to them by id.
  assert.deepEqual(codes(broken((_, org) => (org.programs[0].outcomes = [{ name: "Written in the wrong place" }]))), ["placement"]);

  // A list where one value belongs, and one value where a list belongs.
  assert.deepEqual(codes(broken((_, org) => (org.legalName = ["Northside", "Kitchen"]))), ["one-value"]);
  assert.deepEqual(codes(broken((_, org) => (org.indicators[0].reports[0].start = ["2025-01-01"]))), ["one-value"]);
  assert.deepEqual(codes(broken((_, org) => (org.indicators = org.indicators[0]))), ["list"]);

  // The wrong kind of value.
  assert.deepEqual(codes(broken((_, org) => (org.indicators[0].reports[0].value = true))), ["value"]);
  assert.deepEqual(codes(broken((_, org) => (org.indicators[0].reports[0].end = "end of 2025"))), ["value"]);
  assert.deepEqual(codes(broken((_, org) => (org.indicators[0].name = 5))), ["value"]);
  assert.deepEqual(codes(broken((_, org) => org.indicators.push(42))), ["value"]);
});

test("the key table is consistent", () => {
  for (const [cls, spec] of Object.entries(KEY_TABLE)) {
    const keys = spec.keys.map((k) => k.key);
    assert.equal(new Set(keys).size, keys.length, `${cls} has a key twice`);
    for (const key of spec.keys) {
      assert.match(key.property, /^[a-z0-9]+:[A-Za-z_]+$/, `${cls}.${key.key}`);
      assert.ok(!["id", "type"].includes(key.key) && !key.key.startsWith("x-"));
      if (key.kind === "link") assert.ok(key.target in KEY_TABLE, `${cls}.${key.key} points to an unknown class`);
      // Only outcomes and indicators are always written on their organization.
      if (key.byId) assert.ok(["Outcome", "Indicator"].includes(key.target));
    }
  }
});
