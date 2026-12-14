import { problemLine } from "./capsule-simple.js";
import { jsonLdToSimple } from "./jsonld-to-simple.js";
import { isSimpleJson, readSimpleJson } from "./simple.js";
import { simpleToBackpack, type ToBackpackOptions, type ToBackpackResult } from "./simple-to-backpack.js";

export type { ToBackpackOptions, ToBackpackResult } from "./simple-to-backpack.js";

/**
 * Convert a CIDS capsule into a draft Digital Backpack organization.md.
 * Takes a capsule in either form, as parsed JSON:
 *
 * - JSON-LD, in the compacted form Common Approach tools write: a
 *   list of objects or an `@graph`, with plain or prefixed keys (`hasName`,
 *   `cids:hasName`). It is read into simple JSON first.
 * - simple JSON (plain JSON with no linked data, format "cids-simple/0.1").
 */
export function toBackpack(capsule: unknown, options: ToBackpackOptions = {}): ToBackpackResult {
  if (isSimpleJson(capsule)) {
    const { file, unknownKeys, problems } = readSimpleJson(capsule);
    const result = simpleToBackpack(file, options);
    const { notCarried, warnings } = result.report;
    if (unknownKeys.length) {
      // Before the closing line about what a capsule never holds.
      notCarried.splice(notCarried.length - 1, 0, `Simple JSON keys this tool does not read: ${unknownKeys.join(", ")}`);
    }
    warnings.push(...problems.map(problemLine));
    return result;
  }
  const { file, notes } = jsonLdToSimple(capsule);
  return simpleToBackpack(file, { ...options, source: notes });
}
