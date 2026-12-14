// Backpack → capsule (JSON-LD), or the same capsule as simple JSON.
export {
  convert,
  convert as toCapsule,
  toSimpleJson,
  formatReport,
  reportingPeriod,
  slug,
  CIDS_CONTEXT,
  CFO_NAMESPACE,
  type Capsule,
  type ConvertOptions,
  type ConvertResult,
  type JsonLdNode,
  type Report,
  type ToSimpleJsonResult,
} from "./convert.js";
export type { BackpackToSimpleOptions } from "./backpack-to-simple.js";
export {
  parseBackpack,
  parseAmount,
  type Backpack,
  type BackpackMetric,
  type BackpackFinancials,
  type BackpackProgram,
} from "./parse.js";
// Capsule, in either form → backpack.
export { toBackpack, type ToBackpackOptions, type ToBackpackResult } from "./reverse.js";
// A capsule from one form into the other.
export {
  capsuleToSimpleJson,
  simpleJsonToCapsule,
  type CapsuleToSimpleJsonResult,
  type SimpleJsonToCapsuleOptions,
  type SimpleJsonToCapsuleResult,
} from "./capsule-simple.js";
// Simple JSON: the format string, telling it from a JSON-LD capsule, and checking a file.
export {
  SIMPLE_FORMAT,
  checkSimpleJson,
  isSimpleJson,
  type SimpleFile,
  type SimpleIndicator,
  type SimpleOrganization,
  type SimpleOutcome,
  type SimpleProblem,
  type SimpleProgram,
  type SimpleReport,
} from "./simple.js";
