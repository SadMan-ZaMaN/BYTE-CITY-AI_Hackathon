// Turns a ruleset's English rule texts into compiled rules using Gemini (free tier),
// with an in-memory cache by text and deterministic checks of the outcome words.
const SYSTEM_PROMPT = require('./prompt');
const { FEATURES, BUILTINS, EVENT_KEYS } = require('./facts');

const API_KEY = process.env.GEMINI_API_KEY || '';
// First model is the most accurate; later ones are faster fallbacks.
const MODELS = (process.env.GEMINI_MODELS || 'gemini-3.5-flash,gemini-3.5-flash-lite,gemini-flash-lite-latest')
  .split(',').map((m) => m.trim()).filter(Boolean);
const THINKING_LEVEL = process.env.GEMINI_THINKING_LEVEL || 'low'; // used for non-lite Gemini 3 models
const PRIMARY_CAP_MS = Number(process.env.GEMINI_PRIMARY_CAP_MS) || 4500;

// Repairs keyword names the model wrote without their prefix (e.g. "senders_15m" -> "f.senders_15m").
function fixFact(name) {
  if (typeof name !== 'string') return name;
  if (name.startsWith('event.') || name.startsWith('undefined.') || BUILTINS.has(name) || FEATURES[name]) return name;
  if (FEATURES['f.' + name]) return 'f.' + name;
  if (EVENT_KEYS.has(name)) return 'event.' + name;
  if (name.startsWith('f.') && EVENT_KEYS.has(name.slice(2))) return 'event.' + name.slice(2);
  return name;
}
function fixCond(c) {
  if (!c || typeof c !== 'object') return c;
  if (Array.isArray(c.all)) return { all: c.all.map(fixCond) };
  if (Array.isArray(c.any)) return { any: c.any.map(fixCond) };
  if (c.not !== undefined) return { not: fixCond(c.not) };
  return { ...c, fact: fixFact(c.fact) };
}

const OPS = new Set(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'not_in', 'contains_any', 'is_missing']);
const DECISIONS = new Set(['APPROVE', 'HOLD', 'DECLINE']);
const REASONS = new Set(['ACCOUNT_TAKEOVER', 'MULE_ACTIVITY', 'SOCIAL_ENGINEERING_SCAM', 'CARD_TESTING', 'DORMANT_REACTIVATION', 'NONE']);

const cache = new Map(); // text -> Promise<{when, decision, reason, freeze, stop}>

// Testing aid: COMPILE_FIXTURES=path.json preloads { "<text>": {when, decision, reason, freeze, stop} }.
if (process.env.COMPILE_FIXTURES) {
  const fx = JSON.parse(require('node:fs').readFileSync(process.env.COMPILE_FIXTURES, 'utf8'));
  for (const [text, c] of Object.entries(fx)) cache.set(text, Promise.resolve(c));
}

// ---- condition validation -------------------------------------------------
function validCond(c, depth = 0) {
  if (!c || typeof c !== 'object' || Array.isArray(c) || depth > 12) return false;
  if ('all' in c) return Array.isArray(c.all) && c.all.every((x) => validCond(x, depth + 1));
  if ('any' in c) return Array.isArray(c.any) && c.any.every((x) => validCond(x, depth + 1));
  if ('not' in c) return validCond(c.not, depth + 1);
  if (typeof c.fact !== 'string' || !OPS.has(c.op)) return false;
  const v = c.value;
  switch (c.op) {
    case 'gt': case 'gte': case 'lt': case 'lte':
      return typeof v === 'number';
    case 'in': case 'not_in':
      return Array.isArray(v);
    case 'contains_any':
      return Array.isArray(v) && v.every((x) => typeof x === 'string');
    case 'is_missing':
      return true;
    default:
      return ['string', 'number', 'boolean'].includes(typeof v) || v === null;
  }
}

// ---- deterministic outcome reading (Rule Language 1.7: outcome words never vary) ----
const stripQuotes = (t) => t.replace(/"[^"]*"|“[^”]*”/g, ' ');

function outcomeFromText(text) {
  const t = stripQuotes(text).toLowerCase();
  const out = {};
  const dec = new Set();
  if (/\bapprov(e|ed|es|ing)\b/.test(t)) dec.add('APPROVE');
  if (/\bhold(s|ing)?\b|\bheld\b/.test(t)) dec.add('HOLD');
  if (/\bdeclin(e|ed|es|ing)\b/.test(t)) dec.add('DECLINE');
  if (dec.size === 1) out.decision = [...dec][0];

  const rs = new Set();
  if (/account takeover/.test(t)) rs.add('ACCOUNT_TAKEOVER');
  if (/mule activity/.test(t)) rs.add('MULE_ACTIVITY');
  if (/social engineering scam/.test(t)) rs.add('SOCIAL_ENGINEERING_SCAM');
  if (/card testing/.test(t)) rs.add('CARD_TESTING');
  if (/dormant reactivation/.test(t)) rs.add('DORMANT_REACTIVATION');
  if (/no fraud reason/.test(t)) rs.add('NONE');
  if (rs.size === 1) out.reason = [...rs][0];

  out.freezeWord = /\bfreez(e|es|ing)\b/.test(t);

  const stop = /\b(don['’]?t|do not|never|no longer)\b[^.;]{0,25}\bcheck\b[^.;]{0,25}\bfurther\b|\bno further rules\b|\bany further rules\b/.test(t);
  const cont = /\bkeep(s|ing)? checking\b|\bcontinue checking\b/.test(t);
  if (stop !== cont) out.stop = stop;
  return out;
}

function finalize(text, llm) {
  const o = outcomeFromText(text);
  const decision = o.decision || llm.decision;
  const reason = o.reason || llm.reason;
  const stop = o.stop !== undefined ? o.stop : !!llm.stop;
  const freeze = decision === 'DECLINE' && (o.freezeWord || (!!llm.freeze && o.freezeWord));
  const when = fixCond(llm.when);
  if (!DECISIONS.has(decision) || !REASONS.has(reason) || !validCond(when)) throw new Error('invalid compiled rule');
  return { when, decision, reason, freeze, stop };
}

// ---- Gemini ------------------------------------------------------------------
async function callGemini(model, rules, deadline, capMs = Infinity) {
  const remaining = Math.min(deadline - Date.now(), capMs);
  if (remaining < 500) throw new Error('no time left');
  const generationConfig = { temperature: 0, responseMimeType: 'application/json', maxOutputTokens: 8192 };
  if (/2\.5/.test(model)) generationConfig.thinkingConfig = { thinkingBudget: 0 };
  else if (!/lite/.test(model) && THINKING_LEVEL !== 'none') generationConfig.thinkingConfig = { thinkingLevel: THINKING_LEVEL };
  const body = {
    systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
    contents: [{ role: 'user', parts: [{ text: 'Translate these rules:\n' + JSON.stringify(rules) }] }],
    generationConfig,
  };
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': API_KEY },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(remaining),
  });
  if (!r.ok) throw new Error(`${model} HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const data = await r.json();
  const text = (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('');
  const json = JSON.parse(text.replace(/^```(json)?|```$/g, '').trim());
  const list = Array.isArray(json) ? json : json.rules;
  if (!Array.isArray(list)) throw new Error('bad LLM output');
  return list;
}

// Compiles uncached texts in one request; tries each model in turn until the deadline.
async function compileTexts(items, deadline) {
  if (!API_KEY) throw new Error('GEMINI_API_KEY is not set');
  let lastErr;
  for (let attempt = 0; attempt < MODELS.length * 2; attempt++) {
    const model = MODELS[attempt % MODELS.length];
    try {
      const t0 = Date.now();
      const cap = attempt === 0 && MODELS.length > 1 ? PRIMARY_CAP_MS : Infinity;
      const list = await callGemini(model, items.map((x) => ({ id: x.id, text: x.text })), deadline, cap);
      const byId = new Map(list.map((x) => [x.id, x]));
      const out = items.map((x) => finalize(x.text, byId.get(x.id) || {}));
      console.log(`compiled ${items.length} rule(s) with ${model} in ${Date.now() - t0} ms`);
      return out;
    } catch (e) {
      lastErr = e;
      console.error(`compile attempt ${attempt + 1} (${model}) failed: ${e.message}`);
      if (deadline - Date.now() < 800) break;
    }
  }
  throw lastErr || new Error('compile failed');
}

// Returns [{id, priority, enabled, when, decision, reason, freeze, stop}] or throws.
async function compileRuleset(rulesJson, deadline) {
  const rules = Array.isArray(rulesJson.rules) ? rulesJson.rules : [];
  const enabled = rules.filter((r) => r.enabled);
  const todo = [];
  for (const r of enabled) {
    if (!cache.has(r.text)) {
      let resolve, reject;
      const p = new Promise((res, rej) => { resolve = res; reject = rej; });
      p.catch(() => {});
      cache.set(r.text, p);
      todo.push({ id: r.id, text: r.text, resolve, reject });
    }
  }
  if (todo.length) {
    try {
      const compiled = await compileTexts(todo, deadline);
      todo.forEach((t, i) => t.resolve(compiled[i]));
    } catch (e) {
      todo.forEach((t) => { cache.delete(t.text); t.reject(e); });
      throw e;
    }
  }
  const out = [];
  for (const r of rules) {
    if (!r.enabled) {
      out.push({ id: r.id, priority: r.priority, enabled: false });
      continue;
    }
    const c = await cache.get(r.text);
    out.push({ id: r.id, priority: r.priority, enabled: true, ...c });
  }
  return out;
}

module.exports = { compileRuleset, outcomeFromText };
