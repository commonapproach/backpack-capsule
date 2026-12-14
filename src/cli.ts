#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { capsuleToSimpleJson, simpleJsonToCapsule } from "./capsule-simple.js";
import { convert, formatReport, toSimpleJson, type Capsule, type ConvertOptions, type Report } from "./convert.js";
import { checkSimpleJson, isSimpleJson, SIMPLE_FORMAT } from "./simple.js";
import { toBackpack } from "./reverse.js";

const HELP = `backpack-capsule — convert between Digital Backpack markdown and CIDS impact data capsules

Usage:
  backpack-capsule <file | https://… | -> [options]

The direction comes from the input:
  a backpack organization.md   →  a CIDS capsule (JSON-LD)
  a CIDS capsule               →  a draft backpack organization.md

The input can be a local file, a web address (GitHub links work), or "-" for stdin.

Options:
  -o, --out <file>      Where to write the result ("-" for stdout)
                        Default: <input>.capsule.jsonld or <input>.backpack.md
      --to <format>     Write something other than the default:
                          capsule   a CIDS capsule (JSON-LD)
                          simple    the capsule as simple JSON  (<input>.capsule.json)
                          backpack  a draft organization.md
  -h, --help            Show this help

A capsule can be read in either form: JSON-LD or simple JSON.

When reading a backpack:
      --calendar-year   Read metric years as calendar years instead of fiscal years
      --no-common-form  Leave out financials (Common Form vocabulary)

When writing a capsule (JSON-LD):
      --base <iri>      Base IRI for IDs (default: the organization's website)
      --graph           Write one @context + @graph instead of a list of objects
      --validate        Check the capsule against the CIDS Basic Tier rules

When writing a backpack:
      --org <name|id>   Which organization to write, when the capsule holds several
`;

type Form = "backpack" | "capsule" | "simple";
const FORMS: Form[] = ["backpack", "capsule", "simple"];
/** How each form is named at the start and at the end of "X → y". */
const FROM: Record<Form, string> = { backpack: "Backpack", capsule: "Capsule", simple: "Capsule (simple JSON)" };
const TO: Record<Form, string> = { backpack: "backpack", capsule: "capsule", simple: "capsule (simple JSON)" };
const A: Record<Form, string> = { backpack: "a backpack", capsule: "a capsule (JSON-LD)", simple: "a capsule as simple JSON" };
const EXTENSION: Record<Form, string> = { backpack: ".backpack.md", capsule: ".capsule.jsonld", simple: ".capsule.json" };

async function main(argv: string[]): Promise<number> {
  const options: ConvertOptions = {};
  let input: string | undefined;
  let out: string | undefined;
  let to: Form | undefined;
  let validate = false;
  let org: string | undefined;
  /** Options that only make sense for some conversions, by when they apply. */
  const readingBackpack: string[] = [];
  const writingCapsule: string[] = [];
  const writingData: string[] = [];
  const writingBackpack: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${arg} needs a value`);
      return v;
    };
    if (arg === "-h" || arg === "--help") {
      process.stdout.write(HELP);
      return 0;
    } else if (arg === "-o" || arg === "--out") out = next();
    else if (arg === "--to") {
      const form = next().toLowerCase();
      if (!FORMS.includes(form as Form)) throw new Error(`--to takes capsule, simple or backpack, not "${form}"`);
      to = form as Form;
    } else if (arg === "--org") (org = next()), writingBackpack.push(arg);
    else if (arg === "--base") (options.base = next()), writingCapsule.push(arg);
    else if (arg === "--calendar-year") (options.yearBasis = "calendar"), readingBackpack.push(arg);
    else if (arg === "--no-common-form") (options.commonForm = false), readingBackpack.push(arg);
    else if (arg === "--graph") (options.format = "graph"), writingCapsule.push(arg);
    else if (arg === "--validate") (validate = true), writingData.push(arg);
    else if (arg.startsWith("-") && arg !== "-") throw new Error(`Unknown option ${arg}`);
    else if (input === undefined) input = arg;
    else throw new Error(`Unexpected argument ${arg}`);
  }

  if (!input) {
    process.stderr.write(HELP);
    return 2;
  }

  const source = await readInput(input);
  // The report goes to stderr so `-o -` can be piped.
  const say = (text: string) => process.stderr.write(`${text}\n`);
  // Reading from stdin has no file name to build on, so the result goes to stdout.
  if (input === "-") out ??= "-";
  const inputName = basename(isUrl(input) ? new URL(input).pathname : input);

  // A capsule is JSON, in either form; a backpack is markdown that starts with "---".
  let parsed: unknown;
  const isJson = /^\s*[[{]/.test(source);
  if (isJson) {
    try {
      parsed = JSON.parse(source);
    } catch (err) {
      throw new Error(`The input looks like JSON but could not be read: ${err instanceof Error ? err.message : err}`);
    }
  }
  const from: Form = !isJson ? "backpack" : isSimpleJson(parsed) ? "simple" : "capsule";
  // A capsule is the default export: it is the format software already produces and accepts.
  const target: Form = to ?? (from === "backpack" ? "capsule" : "backpack");
  if (target === from) {
    const others = FORMS.filter((f) => f !== from).join(" or ");
    throw new Error(`The input is already ${A[from]}. Use --to ${others} to choose what to write.`);
  }

  const applies = (flags: string[], when: boolean, condition: string) => {
    if (flags.length && !when) {
      throw new Error(
        `${flags.join(", ")} only appl${flags.length > 1 ? "y" : "ies"} when ${condition}. This run reads ${A[from]} and writes ${A[target]}.`,
      );
    }
  };
  applies(readingBackpack, from === "backpack", "reading a backpack");
  applies(writingCapsule, target === "capsule", "writing a capsule as JSON-LD");
  applies(writingData, target !== "backpack", "writing a capsule");
  applies(writingBackpack, target === "backpack", "writing a backpack");

  // ---- Convert ---------------------------------------------------------------
  let text: string;
  let report: Report;
  let capsule: Capsule | undefined;
  let simple: unknown;
  if (target === "backpack") {
    const result = toBackpack(parsed, { organization: org, today: localDate() });
    text = result.markdown;
    report = result.report;
  } else if (target === "simple") {
    const result = from === "backpack" ? toSimpleJson(source, options) : capsuleToSimpleJson(parsed);
    simple = result.simple;
    text = `${JSON.stringify(simple, null, 2)}\n`;
    report = result.report;
  } else {
    const result =
      from === "backpack" ? convert(source, options) : simpleJsonToCapsule(parsed, { base: options.base, format: options.format });
    capsule = result.capsule;
    text = `${JSON.stringify(capsule, null, 2)}\n`;
    report = result.report;
  }

  // ---- Write -----------------------------------------------------------------
  if (out === "-") {
    process.stdout.write(text);
  } else {
    const chosen = out !== undefined;
    const stem = from === "backpack" ? inputName.replace(/\.md$/i, "") : inputName.replace(/(\.capsule)?\.(jsonld|json)$/i, "");
    out ??= `${stem}${EXTENSION[target]}`;
    if (!isUrl(input) && input !== "-" && resolve(out) === resolve(input)) {
      throw new Error(`${out} is the input file. Use -o to choose where to write the result.`);
    }
    // A draft backpack gets edited by hand afterwards, so never replace one silently.
    if (target === "backpack" && !chosen && existsSync(out)) {
      throw new Error(`${out} already exists. Use -o to choose where to write the draft.`);
    }
    writeFileSync(out, text);
  }

  say(`${FROM[from]} → ${TO[target]}\n`);
  say(formatReport(report));

  let exit = 0;
  if (target === "backpack") {
    say("\nThis is a draft: the organization should review it and complete the placeholder sections.");
  } else if (target === "simple") {
    const problems = checkSimpleJson(simple);
    say("");
    if (problems.length) {
      say(`✘ Fails the simple JSON check: ${problems.length} problem(s)`);
      for (const p of problems) say(`  ${p.path || "(file)"} — ${p.message}`);
      exit = 1;
    } else {
      say(`✔ Passes the simple JSON check (format ${SIMPLE_FORMAT})`);
    }
  } else if (validate) {
    const { validateBasicTier, formatValidation } = await import("./validate.js");
    const result = await validateBasicTier(capsule as Capsule);
    say("");
    say(formatValidation(result));
    if (!result.conforms) exit = 1;
  } else {
    say("");
    say("Not validated (run again with --validate to check against CIDS Basic Tier).");
  }
  if (out !== "-") say(`\nWrote ${out}`);
  return exit;
}

const isUrl = (input: string) => /^https?:\/\//i.test(input);

function localDate(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** The input can be a local file, a web address, or "-" for stdin. */
async function readInput(input: string): Promise<string> {
  if (input === "-") return readFileSync(0, "utf8");
  if (!isUrl(input)) return readFileSync(input, "utf8");
  // A github.com page link ("…/blob/…") returns HTML, so fetch the raw file instead.
  const url = input.replace(
    /^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/blob\/(.+)$/i,
    "https://raw.githubusercontent.com/$1/$2/$3",
  );
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not download ${url} (${res.status} ${res.statusText})`);
  return res.text();
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    process.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  },
);
