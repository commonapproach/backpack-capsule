// A capsule is JSON-LD, and that is the default export. The same capsule can also be
// written and read as simple JSON (plain JSON with no linked data).
// These tests cover writing both from a backpack, reading both into a backpack,
// converting one into the other, and the command line tool that does all of it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  SIMPLE_FORMAT,
  capsuleToSimpleJson,
  checkSimpleJson,
  isSimpleJson,
  simpleJsonToCapsule,
  parseBackpack,
  toBackpack,
  toCapsule,
  toSimpleJson,
} from "../dist/index.js";

const fixture = (name) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
const backpack = readFileSync(fixture("riverside-food-bank.md"), "utf8").replace(
  "- **Outcomes tracked**: <!-- Org to complete -->",
  "- **Outcomes tracked**: fewer skipped meals, lower household food costs",
);
const jsonld = JSON.parse(readFileSync(fixture("northside-kitchen.jsonld"), "utf8"));

// ---- a backpack, written as a capsule in either form ---------------------------

test("a backpack can be exported as a capsule or as simple JSON, and both hold the same data", () => {
  const asJsonLd = toCapsule(backpack);
  const asSimple = toSimpleJson(backpack);

  assert.ok(Array.isArray(asJsonLd.capsule) && asJsonLd.capsule[0]["@type"]);
  assert.equal(asSimple.simple.format, "cids-simple/0.1");
  assert.equal(asSimple.simple.format, SIMPLE_FORMAT);
  assert.deepEqual(checkSimpleJson(asSimple.simple), []);
  assert.equal(asSimple.simple.organizations[0].indicators[0].reports[0].value, 48000);

  // The simple JSON export, written as JSON-LD, is the JSON-LD export.
  assert.deepEqual(simpleJsonToCapsule(asSimple.simple).capsule, asJsonLd.capsule);
  assert.deepEqual(asSimple.report.counts, asJsonLd.report.counts);
  // The options that are about reading the backpack apply to both.
  assert.equal(toSimpleJson(backpack, { yearBasis: "calendar" }).simple.organizations[0].indicators[0].reports[0].start, "2024-01-01");
  assert.equal(toSimpleJson(backpack, { commonForm: false }).simple.organizations[0]["x-cfo:financialInformation"], undefined);
});

test("a simple JSON export says which field names are this tool's own", () => {
  const { report } = toSimpleJson(backpack);
  assert.ok(report.warnings.some((w) => w.includes('"x-cfo:financialInformation"') && w.includes("this tool's own")));
  assert.ok(!toSimpleJson(backpack, { commonForm: false }).report.warnings.some((w) => w.includes("x-cfo")));
  // The JSON-LD export has no such field, so it has no such note.
  assert.ok(!toCapsule(backpack).report.warnings.some((w) => w.includes("x-cfo")));
});

test("isSimpleJson tells a capsule in simple JSON from a JSON-LD capsule", () => {
  assert.equal(isSimpleJson(toSimpleJson(backpack).simple), true);
  assert.equal(isSimpleJson(toCapsule(backpack).capsule), false);
  assert.equal(isSimpleJson(toCapsule(backpack, { format: "graph" }).capsule), false);
  assert.equal(isSimpleJson(jsonld), false);
  // A file with the wrong version, or with no `format`, is still simple JSON: it is read, and refused with the reason.
  assert.equal(isSimpleJson({ format: "cids-simple/0.2", organizations: [] }), true);
  assert.equal(isSimpleJson({ organizations: [] }), true);
  assert.equal(isSimpleJson({ "@context": "x", "@type": "cids:Organization" }), false);
  assert.equal(isSimpleJson("cids-simple/0.1"), false);
});

// ---- a capsule in either form, into a backpack ---------------------------------

test("toBackpack takes a capsule in either form and writes the same backpack", () => {
  const fromJsonLd = toBackpack(jsonld);
  const { simple } = capsuleToSimpleJson(jsonld);
  const fromSimple = toBackpack(simple);
  assert.equal(fromSimple.markdown, fromJsonLd.markdown);
  assert.equal(parseBackpack(fromSimple.markdown).metrics.length, 3);
  // Choosing an organization works for both: by name, and by the id each form has.
  assert.equal(parseBackpack(toBackpack(simple, { organization: "a made-up funder" }).markdown).frontmatter.name, "A Made-up Funder");
  assert.equal(parseBackpack(toBackpack(jsonld, { organization: "https://example.org/Organization/funderplaceholder" }).markdown).frontmatter.name, "A Made-up Funder");

  // And a backpack survives the trip through either form.
  const viaSimple = toBackpack(toSimpleJson(backpack).simple).markdown;
  const viaJsonLd = toBackpack(toCapsule(backpack).capsule).markdown;
  assert.equal(viaSimple, viaJsonLd);
});

// ---- one form into the other --------------------------------------------------

test("a JSON-LD capsule is written as simple JSON, and the report says what was left out", () => {
  const { simple, report } = capsuleToSimpleJson(jsonld);
  assert.deepEqual(checkSimpleJson(simple), []);
  assert.deepEqual(simple.organizations.map((o) => o.legalName), ["Northside Community Kitchen", "A Made-up Funder"]);
  assert.equal(report.title, "Capsule (simple JSON) for Northside Community Kitchen and 1 other organization(s)");
  assert.deepEqual(report.mapped, [
    "Capsule objects written as simple JSON: 2 Organization, 1 Address, 1 OrganizationID, 1 OrganizationProfile, 1 Person, 2 Outcome, 3 Indicator, 3 IndicatorReport",
  ]);
  // A class the key table does not cover, the property that pointed to it, and the IRIs.
  assert.ok(report.notCarried.some((n) => n.endsWith(": 1 cids:Theme")));
  assert.ok(report.notCarried.includes("Properties this tool has no simple JSON key for: Outcome.forTheme"));
  assert.ok(report.notCarried.some((n) => n.startsWith("The @id of every object")));
  assert.deepEqual(report.counts, { indicators: 3, indicatorReports: 3, financialYears: 0, programs: 0, outcomes: 2 });
});

test("a capsule in simple JSON is written as JSON-LD", () => {
  const { simple } = capsuleToSimpleJson(jsonld);
  const { capsule, report } = simpleJsonToCapsule(simple, { base: "https://northsidekitchen.example" });
  const types = capsule.map((n) => [n["@type"]].flat()[0]);
  assert.equal(types.filter((t) => t === "cids:Indicator").length, 3);
  assert.equal(types.filter((t) => t === "cids:IndicatorReport").length, 3);
  assert.ok(capsule.every((n) => n["@id"].startsWith("https://northsidekitchen.example/")));
  // Everything linked data needs is back: both link directions, and the number inside a Measure.
  const report2025 = capsule.find((n) => n.hasName === "Northside Community Kitchen - 2025 - Meals served");
  assert.deepEqual(report2025.value, { "@type": "i72:Measure", hasNumericalValue: "21400" });
  assert.equal(report2025.forIndicator, "https://northsidekitchen.example/Indicator/mealsserved");
  assert.deepEqual(report.notCarried, []);
  // Reading it again gives the same simple JSON.
  assert.deepEqual(capsuleToSimpleJson(capsule).simple, simple);
  assert.deepEqual(capsuleToSimpleJson(simpleJsonToCapsule(simple, { base: "https://northsidekitchen.example", format: "graph" }).capsule).simple, simple);
});

test("with no web address and no base, ids fall back the way a backpack's do, and the report says so", () => {
  const { simple } = capsuleToSimpleJson(jsonld);
  const { capsule, report } = simpleJsonToCapsule(simple);
  assert.ok(capsule[0]["@id"].startsWith("urn:backpack:northsidecommunitykitchen/"));
  assert.ok(report.warnings.some((w) => w.includes("no web address") && w.includes("--base")));
  assert.throws(() => simpleJsonToCapsule({ format: SIMPLE_FORMAT, organizations: [] }), /has no organizations/);
});

// ---- a capsule in simple JSON from another tool -------------------------------

/** A made-up file that uses keys of the format this tool's key table does not cover. */
const fromAnotherTool = () => ({
  format: "cids-simple/0.1",
  organizations: [
    {
      legalName: "Northside Community Kitchen",
      webAddress: "https://northsidekitchen.example",
      organizationIDs: [{ identifier: "BN000000000", issuedBy: "codelist:CanadianCorporateRegistries#on" }],
      reportInfos: [{ name: "Report 2025", start: "2025-01-01", end: "2025-12-31" }],
      outcomes: [
        {
          id: "food-security",
          name: "Improve food security",
          themes: [{ id: "sdg-2", name: "Zero hunger", codes: ["sdg:2"] }],
          indicators: ["meals-served"],
        },
      ],
      indicators: [
        {
          id: "meals-served",
          name: "Meals served",
          unit: "meals",
          unitOfMeasure: "cids:unspecifiedUnit",
          themes: ["sdg-2"],
          reports: [{ name: "2025", value: 21400, start: "2025-01-01", end: "2025-12-31" }],
        },
      ],
    },
  ],
});

test("keys this tool does not know are not an error; they are named in the report", () => {
  const file = fromAnotherTool();
  // To a backpack.
  const draft = toBackpack(file);
  assert.deepEqual(parseBackpack(draft.markdown).metrics.map((m) => [m.metric, m.value, m.unit, m.year]), [["Meals served", 21400, "meals", 2025]]);
  assert.ok(draft.markdown.includes("# Outcome: Improve food security"));
  assert.ok(draft.report.notCarried.includes("Simple JSON keys this tool does not read: Organization.reportInfos, Outcome.themes, Indicator.themes"));
  // The closing line stays last.
  assert.match(draft.report.notCarried.at(-1), /^Not in a capsule, left for the org to complete/);

  // To JSON-LD.
  const { capsule, report } = simpleJsonToCapsule(file);
  assert.ok(report.notCarried.includes("Keys with no place in the capsule yet (this tool's key table does not cover them): Organization.reportInfos, Outcome.themes, Indicator.themes"));
  assert.ok(!JSON.stringify(capsule).includes("Zero hunger"));
  // A code with a prefix this tool knows becomes its URL. One it does not know is written as it is, and flagged.
  const indicator = capsule.find((n) => n["@type"] === "cids:Indicator");
  assert.equal(indicator.unit_of_measure, "https://ontology.commonapproach.org/cids#unspecifiedUnit");
  assert.equal(capsule.find((n) => n["@type"] === "org:OrganizationID").issuedBy, "codelist:CanadianCorporateRegistries#on");
  assert.ok(report.warnings.some((w) => w.startsWith("1 code(s) were written as they are") && w.endsWith("codelist:CanadianCorporateRegistries#on")));
  // The file itself is not changed by being read.
  assert.deepEqual(file, fromAnotherTool());
});

test("a file that is not format 0.1, or breaks the rules, is refused with the reasons", () => {
  const change = (fn) => {
    const file = fromAnotherTool();
    fn(file, file.organizations[0]);
    return file;
  };
  for (const convert of [toBackpack, simpleJsonToCapsule]) {
    assert.throws(() => convert(change((f) => (f.format = "cids-simple/0.2"))), /format is "cids-simple\/0\.2"\. This tool reads "cids-simple\/0\.1"/);
    assert.throws(() => convert(change((f) => delete f.format)), /has no `format`/);
    assert.throws(() => convert(change((_, org) => (org.legalName = ["A", "B"]))), /1 problem\(s\), so it was not converted:\n {2}organizations\[0\]\.legalName: "legalName" holds one value/);
    assert.throws(() => convert(change((_, org) => (org.indicators[0].reports[0].value = true))), /"value" must be a number/);
    assert.throws(() => convert(change((_, org) => org.indicators.push({ id: "meals-served", name: "Again" }))), /used more than once/);
  }
  // A link to an id that is not in the file does not stop the conversion: the link is left out, and the report says so.
  const dangling = change((_, org) => org.outcomes[0].indicators.push("no-such-indicator"));
  assert.ok(toBackpack(dangling).report.warnings.some((w) => w.includes('No item in the file has the id "no-such-indicator"')));
  const written = simpleJsonToCapsule(dangling);
  assert.ok(written.report.warnings.some((w) => w.includes("no-such-indicator")));
  assert.equal(written.capsule.find((n) => n["@type"] === "cids:Outcome").hasIndicator.length, 1);
});

// ---- the command line tool ----------------------------------------------------

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
function run(args, { input, cwd } = {}) {
  const r = spawnSync(process.execPath, [cli, ...args], { input, cwd, encoding: "utf8" });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

test("cli: --to chooses what to write, and the default is unchanged", () => {
  // A backpack becomes a JSON-LD capsule unless --to says otherwise.
  const byDefault = run(["-"], { input: backpack });
  assert.equal(byDefault.code, 0);
  assert.equal(JSON.parse(byDefault.out)[0]["@type"][0], "cids:Organization");
  assert.match(byDefault.err, /^Backpack → capsule\n/);
  assert.deepEqual(JSON.parse(run(["-", "--to", "capsule"], { input: backpack }).out), JSON.parse(byDefault.out));

  const asSimple = run(["-", "--to", "simple"], { input: backpack });
  assert.equal(asSimple.code, 0);
  assert.deepEqual(JSON.parse(asSimple.out), toSimpleJson(backpack).simple);
  assert.match(asSimple.err, /^Backpack → capsule \(simple JSON\)\n/);
  assert.match(asSimple.err, /✔ Passes the simple JSON check \(format cids-simple\/0\.1\)/);

  // A capsule in either form becomes a backpack unless --to says otherwise. The tool tells the forms apart itself.
  const fromJsonLd = run(["-"], { input: JSON.stringify(jsonld) });
  const fromSimple = run(["-"], { input: asSimple.out });
  assert.match(fromJsonLd.err, /^Capsule → backpack\n/);
  assert.match(fromSimple.err, /^Capsule \(simple JSON\) → backpack\n/);
  assert.equal(parseBackpack(fromSimple.out).frontmatter.name, "Riverside Food Bank");
  assert.equal(parseBackpack(fromJsonLd.out).frontmatter.name, "Northside Community Kitchen");

  // One form of capsule into the other.
  const intoSimple = run(["-", "--to", "simple"], { input: JSON.stringify(jsonld) });
  assert.match(intoSimple.err, /^Capsule → capsule \(simple JSON\)\n/);
  assert.deepEqual(JSON.parse(intoSimple.out), capsuleToSimpleJson(jsonld).simple);
  const toJsonLd = run(["-", "--to", "capsule", "--base", "https://northsidekitchen.example", "--validate"], { input: intoSimple.out });
  assert.equal(toJsonLd.code, 0);
  assert.match(toJsonLd.err, /^Capsule \(simple JSON\) → capsule\n/);
  assert.match(toJsonLd.err, /✔ Passes CIDS Basic Tier validation/);
  assert.ok(JSON.parse(toJsonLd.out).every((n) => n["@id"].startsWith("https://northsidekitchen.example/")));
});

test("cli: each form gets its own file name, and the input is never overwritten", () => {
  const dir = mkdtempSync(join(tmpdir(), "backpack-capsule-"));
  writeFileSync(join(dir, "riverside.md"), backpack);
  assert.equal(run(["riverside.md"], { cwd: dir }).code, 0);
  assert.equal(run(["riverside.md", "--to", "simple"], { cwd: dir }).code, 0);
  // From the simple JSON: a draft backpack, and a JSON-LD capsule under a name of its own.
  assert.equal(run(["riverside.capsule.json"], { cwd: dir }).code, 0);
  assert.equal(run(["riverside.capsule.json", "--to", "capsule", "-o", "again.capsule.jsonld"], { cwd: dir }).code, 0);
  assert.deepEqual(readdirSync(dir).sort(), ["again.capsule.jsonld", "riverside.backpack.md", "riverside.capsule.json", "riverside.capsule.jsonld", "riverside.md"]);
  const read = (name) => JSON.parse(readFileSync(join(dir, name), "utf8"));
  assert.equal(read("riverside.capsule.json").format, "cids-simple/0.1");
  assert.deepEqual(read("again.capsule.jsonld"), read("riverside.capsule.jsonld"));

  // A JSON-LD capsule that happens to be called *.capsule.json would be replaced by its own simple JSON.
  writeFileSync(join(dir, "other.capsule.json"), JSON.stringify(jsonld));
  const clash = run(["other.capsule.json", "--to", "simple"], { cwd: dir });
  assert.equal(clash.code, 1);
  assert.match(clash.err, /other\.capsule\.json is the input file\. Use -o/);
  assert.deepEqual(read("other.capsule.json"), jsonld);
});

test("cli: mistakes are explained", () => {
  const fails = (args, input, pattern) => {
    const r = run(args, { input });
    assert.equal(r.code, 1, args.join(" "));
    assert.equal(r.out, "");
    assert.match(r.err, pattern);
  };
  fails(["-", "--to", "backpack"], backpack, /The input is already a backpack\. Use --to capsule or simple/);
  fails(["-", "--to", "capsule"], JSON.stringify(jsonld), /The input is already a capsule \(JSON-LD\)\. Use --to backpack or simple/);
  fails(["-", "--to", "simple"], JSON.stringify(toSimpleJson(backpack).simple), /The input is already a capsule as simple JSON\. Use --to backpack or capsule/);
  fails(["-", "--to", "xml"], backpack, /--to takes capsule, simple or backpack, not "xml"/);
  // An option that has nothing to act on is an error, not something silently ignored.
  fails(["-", "--to", "simple", "--graph"], backpack, /--graph only applies when writing a capsule as JSON-LD\. This run reads a backpack and writes a capsule as simple JSON/);
  fails(["-", "--to", "simple", "--base", "https://x.example"], backpack, /--base only applies when writing a capsule as JSON-LD/);
  fails(["-", "--calendar-year"], JSON.stringify(jsonld), /--calendar-year only applies when reading a backpack/);
  fails(["-", "--validate"], JSON.stringify(jsonld), /--validate only applies when writing a capsule\. This run reads a capsule \(JSON-LD\) and writes a backpack/);
  fails(["-", "--org", "x"], backpack, /--org only applies when writing a backpack/);
  fails(["-"], '{"format":"cids-simple/0.2","organizations":[]}', /This tool reads "cids-simple\/0\.1"/);
});
