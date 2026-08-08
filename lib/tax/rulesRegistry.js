/**
 * Loader for the dated, source-cited tax rules registry (rules/AY<year>.json).
 * Rates/slabs/caps live as data, not code, so a new Finance Act is a JSON
 * update, not an engine change. See CLAUDE.md for the rationale.
 */
const fs = require("fs");
const path = require("path");

const RULES_DIR = path.join(__dirname, "..", "..", "rules");
const STALE_DAYS = 90;
const DEFAULT_ASSESSMENT_YEAR = process.env.ASSESSMENT_YEAR || "2026-27";

const cache = new Map();

function loadRules(assessmentYear) {
  if (cache.has(assessmentYear)) return cache.get(assessmentYear);

  const file = path.join(RULES_DIR, `AY${assessmentYear}.json`);
  if (!fs.existsSync(file)) {
    throw new Error(
      `No rules registry found for AY ${assessmentYear} (expected ${file}). ` +
        `Verify every rate/slab/date online against official sources and create it before computing.`
    );
  }

  const rules = JSON.parse(fs.readFileSync(file, "utf8"));
  const verifiedOn = new Date(rules.verified_on);
  const ageDays = (Date.now() - verifiedOn.getTime()) / 86400000;
  if (!Number.isFinite(ageDays) || ageDays < 0 || ageDays > STALE_DAYS) {
    console.warn(
      `WARNING: rules/AY${assessmentYear}.json was last verified on "${rules.verified_on}" ` +
        `(${Math.round(ageDays)} days ago) — re-verify every field online against official sources ` +
        `and rewrite the registry before trusting this computation.`
    );
  }

  cache.set(assessmentYear, rules);
  return rules;
}

/** Convert a registry [ceiling, rate] pair list (null ceiling = open-ended) into slab objects. */
function toSlabs(pairs) {
  return pairs.map(([upTo, rate]) => ({ upTo: upTo === null ? Infinity : upTo, rate }));
}

function getRules(assessmentYear = DEFAULT_ASSESSMENT_YEAR) {
  return loadRules(assessmentYear);
}

module.exports = { getRules, toSlabs, DEFAULT_ASSESSMENT_YEAR };
