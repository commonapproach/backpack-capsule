import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { convert, parseAmount, reportingPeriod } from "../dist/index.js";
import { validateBasicTier } from "../dist/validate.js";

const fixture = readFileSync(new URL("./fixtures/riverside-food-bank.md", import.meta.url), "utf8");
const byType = (capsule, type) => capsule.filter((n) => [n["@type"]].flat().includes(type));

test("organization fields carry over", () => {
  const { capsule } = convert(fixture);
  const [org] = byType(capsule, "cids:Organization");
  assert.equal(org["@id"], "https://rfb.example.org/Organization/riversidefoodbank");
  assert.equal(org.hasLegalName, "Riverside Food Bank");
  assert.equal(org.hasWebAddress, "https://rfb.example.org");
  assert.match(org.hasPurpose, /^End hunger in the Miami Valley/);
  const [ein] = byType(capsule, "org:OrganizationID");
  assert.equal(ein.hasIdentifier, "12-3456789");
  assert.equal(org.hasID, ein["@id"]);
});

test("metrics become indicators and dated reports", () => {
  const { capsule, report } = convert(fixture);
  const indicators = byType(capsule, "cids:Indicator");
  const reports = byType(capsule, "cids:IndicatorReport");
  // "meals distributed" appears for two years: one Indicator, two reports.
  assert.equal(indicators.length, 2);
  assert.equal(reports.length, 3);
  assert.deepEqual(report.counts, { indicators: 2, indicatorReports: 3, financialYears: 1, programs: 1, outcomes: 0 });

  const fy24 = reports.find((r) => r.hasName === "Riverside Food Bank - FY2024 - meals distributed");
  assert.equal(fy24.value.hasNumericalValue, "48000");
  // fiscal_year_end is 06-30, so FY2024 runs July 2023 to June 2024.
  assert.equal(fy24.startedAtTime, "2023-07-01T00:00:00Z");
  assert.equal(fy24.endedAtTime, "2024-06-30T23:59:59Z");

  const meals = indicators.find((i) => i.hasName === "meals distributed");
  assert.equal(meals.unitDescription, "meals");
  assert.equal(meals.hasIndicatorReport.length, 2);
});

// The fixture's program, with outcomes filled in the way the public examples write them.
const withOutcomes = fixture.replace(
  "- **Outcomes tracked**: <!-- Org to complete -->",
  "- **Outcomes tracked**: fewer skipped meals, lower household\n  food costs, and steadier pantry visits.",
);

test("programs become Programs linked from the organization", () => {
  const { capsule, report } = convert(fixture);
  const [org] = byType(capsule, "cids:Organization");
  const [program] = byType(capsule, "cids:Program");
  assert.equal(program["@id"], "https://rfb.example.org/Program/pantrynetwork");
  assert.equal(program.hasName, "Pantry Network");
  assert.equal(program.hasDescription, "Two walk-in pantry sites open five days a week.");
  assert.deepEqual(org.hasProgram, [program["@id"]]);
  // "Outcomes tracked" is a placeholder in the fixture, so no Outcome is made up.
  assert.equal(byType(capsule, "cids:Outcome").length, 0);
  assert.equal(program.hasOutcome, undefined);
  assert.equal(org.hasOutcome, undefined);
  assert.ok(report.mapped.some((m) => m.startsWith("Programs → 1 Program(s)")));
  // Bullets with no place yet are named, not dropped silently.
  assert.ok(report.notCarried.includes("Programs: Type, Population served (not converted yet)"));
});

test("outcomes tracked become Outcomes linked from their program", () => {
  const { capsule, report } = convert(withOutcomes);
  const [org] = byType(capsule, "cids:Organization");
  const [program] = byType(capsule, "cids:Program");
  const outcomes = byType(capsule, "cids:Outcome");
  assert.deepEqual(
    outcomes.map((o) => o.hasName),
    ["fewer skipped meals", "lower household food costs", "steadier pantry visits"],
  );
  assert.deepEqual(program.hasOutcome, outcomes.map((o) => o["@id"]));
  assert.deepEqual(org.hasOutcome, outcomes.map((o) => o["@id"]));
  for (const o of outcomes) {
    assert.equal(o.forOrganization, org["@id"]);
    // The backpack gives a name only, so no description is invented.
    assert.equal(o.hasDescription, undefined);
  }
  assert.deepEqual(report.counts, { indicators: 2, indicatorReports: 3, financialYears: 1, programs: 1, outcomes: 3 });
  assert.ok(report.warnings.some((w) => w.includes("Outcomes tracked")));
});

test("the same outcome under two programs is one Outcome", () => {
  const two = withOutcomes.replace(
    "## Financials",
    "### Mobile Pantry\n\n- **Description**: A truck route.\n- **Outcomes tracked**: fewer skipped meals; rides, saved\n\n## Financials",
  );
  const { capsule } = convert(two);
  const programs = byType(capsule, "cids:Program");
  const outcomes = byType(capsule, "cids:Outcome");
  assert.equal(programs.length, 2);
  // With a semicolon in the list, a comma stays inside the item.
  assert.deepEqual(outcomes.map((o) => o.hasName).slice(3), ["rides, saved"]);
  assert.equal(outcomes.length, 4);
  assert.equal(programs[1].hasOutcome[0], programs[0].hasOutcome[0]);
});

test("program text the converter cannot read is reported, not dropped silently", () => {
  const loose = fixture.replace(
    "### Pantry Network\n",
    "We run one program today.\n\n### Pantry Network\n\nOpened in 2019 in a church hall.\n",
  );
  const { capsule, report } = convert(loose);
  assert.equal(byType(capsule, "cids:Program").length, 1);
  const line = report.notCarried.find((n) => n.startsWith("Programs: text that is not"));
  assert.match(line, /We run one program today\. Opened in 2019 in a church hall\./);
  // A section with no entries at all is reported the same way.
  const prose = fixture.replace(/## Programs[\s\S]*?(?=## Financials)/, "## Programs\n\nA pantry and a truck.\n\n");
  const none = convert(prose);
  assert.equal(byType(none.capsule, "cids:Program").length, 0);
  assert.ok(none.report.notCarried.some((n) => n.includes("A pantry and a truck.")));
  // The fixture itself has nothing loose.
  assert.ok(!convert(fixture).report.notCarried.some((n) => n.startsWith("Programs: text that is not")));
});

test("no part of the report gives a CIDS tier as the reason", () => {
  const { report } = convert(withOutcomes);
  const all = [...report.mapped, ...report.notCarried, ...report.warnings].join("\n");
  assert.ok(!/tier/i.test(all.replace(/size_tier/g, "")), all);
});

test("calendar-year option", () => {
  const { capsule } = convert(fixture, { yearBasis: "calendar" });
  const r = byType(capsule, "cids:IndicatorReport").find((x) => x.hasName.includes("2024 - households"));
  assert.equal(r.startedAtTime, "2024-01-01T00:00:00Z");
  assert.equal(r.endedAtTime, "2024-12-31T23:59:59Z");
});

test("financials use the Common Form vocabulary", () => {
  const { capsule } = convert(fixture);
  const [fin] = byType(capsule, "cfo:FinancialInformation");
  assert.deepEqual(fin["cfo:forYear"], { "@value": "2024-06-30", "@type": "xsd:date" });
  const figures = fin["cfo:hasFinancialIndicators"];
  assert.deepEqual(figures["cfo:hasTotalRevenues"], { "@value": "1250000", "@type": "xsd:decimal" });
  assert.deepEqual(figures["cfo:hasTotalExpenses"], { "@value": "1180400", "@type": "xsd:decimal" });

  const cidsOnly = convert(fixture, { commonForm: false }).capsule;
  assert.equal(byType(cidsOnly, "cfo:FinancialInformation").length, 0);
  assert.ok(!JSON.stringify(cidsOnly).includes("cfo"));
});

test("placeholders and comments never reach the capsule", () => {
  const { capsule, report } = convert(fixture);
  const text = JSON.stringify(capsule);
  assert.ok(!text.includes("Org to complete"));
  assert.ok(!text.includes("Made-up organization"));
  // Sections that are only placeholders are not reported as lost content.
  assert.ok(!report.notCarried.includes("What we're looking for"));
  assert.ok(report.notCarried.includes("Governance"));
});

test("same input gives the same IDs", () => {
  assert.deepEqual(convert(fixture).capsule, convert(fixture).capsule);
});

test("no website falls back to an EIN-based base and says so", () => {
  const { capsule, report } = convert(fixture.replace(/^website:.*\n/m, ""));
  assert.ok(capsule[0]["@id"].startsWith("urn:ein:123456789/"));
  assert.ok(report.warnings.some((w) => w.includes("no website")));
});

test("graph format", () => {
  const { capsule } = convert(fixture, { format: "graph" });
  assert.ok(Array.isArray(capsule["@graph"]));
});

test("parseAmount", () => {
  assert.deepEqual(parseAmount("$699,731 (contributions 96.3%)"), { value: "699731", rounded: false });
  assert.deepEqual(parseAmount("$91.1M (contributions 93%)"), { value: "91100000", rounded: true });
  assert.deepEqual(parseAmount("$116M"), { value: "116000000", rounded: true });
  assert.deepEqual(parseAmount("$640K"), { value: "640000", rounded: true });
  assert.equal(parseAmount("about two million"), undefined);
});

test("reportingPeriod", () => {
  assert.deepEqual(reportingPeriod(2024, "12-31"), { startDate: "2024-01-01", endDate: "2024-12-31", isCalendar: true });
  assert.deepEqual(reportingPeriod(2024, "06-30"), { startDate: "2023-07-01", endDate: "2024-06-30", isCalendar: false });
  // A February year end follows leap years.
  assert.deepEqual(reportingPeriod(2024, "02-28"), { startDate: "2023-03-01", endDate: "2024-02-29", isCalendar: false });
});

test("the fixture capsule passes CIDS Basic Tier validation", async () => {
  const result = await validateBasicTier(convert(fixture).capsule);
  assert.ok(result.triples > 20, "the capsule should produce RDF statements");
  assert.deepEqual(result.issues.filter((i) => i.severity === "Violation"), []);
  assert.equal(result.conforms, true);
});

test("programs and outcomes reach the RDF the validator checks", async () => {
  const before = await validateBasicTier(convert(fixture).capsule);
  const after = await validateBasicTier(convert(withOutcomes).capsule);
  // Three Outcomes, each with a type, a name and an organization, plus three links
  // from the Program and three from the Organization: 15 more statements.
  assert.equal(after.triples - before.triples, 15);
  assert.equal(after.conforms, true);
});

test("validation really catches a broken capsule", async () => {
  const { capsule } = convert(fixture);
  const broken = capsule.map((n) => {
    if (n["@type"] !== "cids:IndicatorReport") return n;
    const { startedAtTime, ...rest } = n;
    return rest;
  });
  const result = await validateBasicTier(broken);
  assert.equal(result.conforms, false);
  assert.ok(result.issues.some((i) => i.path.endsWith("startedAtTime")));
});
