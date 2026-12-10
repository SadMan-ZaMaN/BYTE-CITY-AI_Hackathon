// Condition evaluation (Rule Language 1.3 and 1.4). Every condition is exactly true or false.

const norm = (s) => s.normalize('NFC').toLowerCase();
const scalarType = (v) => (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean' ? typeof v : null);

function evalCond(c, get) {
  if (!c || typeof c !== 'object') return false;
  if (Array.isArray(c.all)) return c.all.every((x) => evalCond(x, get));
  if (Array.isArray(c.any)) return c.any.some((x) => evalCond(x, get));
  if (c.not !== undefined) return !evalCond(c.not, get);

  const v = get(c.fact);
  const isMissing = v === undefined || v === null;
  if (c.op === 'is_missing') return isMissing;
  if (isMissing) return false;
  const val = c.value;
  const t = scalarType(v);
  if (!t) return false;

  switch (c.op) {
    case 'eq':
      return scalarType(val) === t && v === val;
    case 'neq':
      return scalarType(val) === t && v !== val;
    case 'gt':
      return t === 'number' && typeof val === 'number' && v > val;
    case 'gte':
      return t === 'number' && typeof val === 'number' && v >= val;
    case 'lt':
      return t === 'number' && typeof val === 'number' && v < val;
    case 'lte':
      return t === 'number' && typeof val === 'number' && v <= val;
    case 'in':
      return Array.isArray(val) && val.some((x) => scalarType(x) === t && x === v);
    case 'not_in':
      return Array.isArray(val) && !val.some((x) => scalarType(x) === t && x === v);
    case 'contains_any': {
      if (t !== 'string' || !Array.isArray(val)) return false;
      const hay = norm(v);
      return val.some((x) => typeof x === 'string' && hay.includes(norm(x)));
    }
    default:
      return false;
  }
}

// Collects every fact keyword a condition reads.
function factsOf(c, out = new Set()) {
  if (!c || typeof c !== 'object') return out;
  if (Array.isArray(c.all)) c.all.forEach((x) => factsOf(x, out));
  else if (Array.isArray(c.any)) c.any.forEach((x) => factsOf(x, out));
  else if (c.not !== undefined) factsOf(c.not, out);
  else if (typeof c.fact === 'string') out.add(c.fact);
  return out;
}

const SEVERITY = { APPROVE: 0, HOLD: 1, DECLINE: 2 };

// Runs the live ruleset. rules are pre-sorted, enabled-only compiled rules.
function runRules(ruleset, get) {
  const matched = [];
  for (const r of ruleset.rules) {
    if (evalCond(r.when, get)) {
      matched.push(r);
      if (r.stop) break;
    }
  }
  if (!matched.length) {
    return { decision: ruleset.default.decision, reasons: [ruleset.default.reason], matched };
  }
  let decision = 'APPROVE';
  for (const r of matched) if (SEVERITY[r.decision] > SEVERITY[decision]) decision = r.decision;
  const reasons = [];
  // Only the rules whose decision is the winning one give reasons (organisers' clarification).
  for (const r of matched) if (r.decision === decision && r.reason !== 'NONE' && !reasons.includes(r.reason)) reasons.push(r.reason);
  return { decision, reasons: reasons.length ? reasons : ['NONE'], matched };
}

module.exports = { evalCond, factsOf, runRules };
