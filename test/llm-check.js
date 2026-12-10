// Checks the Gemini rule compiler: lists available Flash models, then compiles sample texts and
// compares with the expected translation. Needs GEMINI_API_KEY (put it in .env).
// Usage: npm run llm-check
const { compileRuleset } = require('../src/compiler');

const CASES = [
  ['If the customer\'s SIM was swapped 60 minutes ago or less, and it\'s a transfer to a payee they have never paid before, and on top of both of those either the amount is 50000 Taka or more or the account has already sent 1 or more outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 10 minutes before this one, then decline it as an account takeover, freeze the account, and don\'t check any further rules.',
    { when: { all: [{ fact: 'f.mins_since_sim_swap', op: 'lte', value: 60 }, { fact: 'counterparty.is_new', op: 'eq', value: true }, { any: [{ fact: 'event.amount', op: 'gte', value: 50000 }, { fact: 'f.out_count_10m', op: 'gte', value: 1 }] }] }, decision: 'DECLINE', reason: 'ACCOUNT_TAKEOVER', freeze: true, stop: true }],
  ['Hold it for the analysts as mule activity, and keep checking the rest, if the payee account has received transfers from 3 or more different accounts in the 15 minutes before this one, counting this one.',
    { when: { fact: 'f.senders_15m', op: 'gte', value: 3 }, decision: 'HOLD', reason: 'MULE_ACTIVITY', freeze: false, stop: false }],
  ['If it is not the case that both the merchant\'s country is one of these: "BD" and the card was used at a point of sale, and the same card already made at least 3 card payments of 100 Taka or less in the 10 minutes before this one, decline it as card testing and don\'t check any further rules.',
    { when: { all: [{ not: { all: [{ fact: 'event.merchant.country', op: 'in', value: ['BD'] }, { fact: 'event.entry_mode', op: 'eq', value: 'POS' }] } }, { fact: 'f.small_card_10m', op: 'gte', value: 3 }] }, decision: 'DECLINE', reason: 'CARD_TESTING', freeze: false, stop: true }],
  ['Approve it with no fraud reason and don\'t check any further rules when the customer\'s segment is something other than elderly customers and the memo contains any of these, ignoring case: "salary", "বেতন".',
    { when: { all: [{ fact: 'event.customer.segment', op: 'neq', value: 'ELDERLY' }, { fact: 'event.memo', op: 'contains_any', value: ['salary', 'বেতন'] }] }, decision: 'APPROVE', reason: 'NONE', freeze: false, stop: true }],
  ['If the customer\'s risk score is more than 80, decline it as an account takeover and keep checking the rest.',
    { when: { fact: 'undefined.*', op: 'gt', value: 80 }, decision: 'DECLINE', reason: 'ACCOUNT_TAKEOVER', freeze: false, stop: false }],
  ['When whether the payee is new equals the number 1, hold it for the analysts as a social engineering scam and keep checking the rest.',
    { when: { fact: 'counterparty.is_new', op: 'eq', value: 1 }, decision: 'HOLD', reason: 'SOCIAL_ENGINEERING_SCAM', freeze: false, stop: false }],
];

const stable = (v) => Array.isArray(v) ? '[' + v.map(stable).join(',') + ']'
  : v && typeof v === 'object' ? '{' + Object.keys(v).sort().map((k) => k + ':' + stable(v[k])).join(',') + '}' : JSON.stringify(v);
const normUndefined = (s) => s.replace(/"undefined\.[^"]*"/g, '"undefined.*"');

(async () => {
  const key = process.env.GEMINI_API_KEY;
  if (!key) { console.log('Set GEMINI_API_KEY in .env first.'); return; }
  const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { headers: { 'x-goog-api-key': key } });
  const models = r.ok ? (await r.json()).models.map((m) => m.name.replace('models/', '')).filter((n) => /flash/.test(n)) : [];
  console.log(r.ok ? `Flash models: ${models.join(', ')}` : `ListModels failed: HTTP ${r.status}`);
  console.log(`Using GEMINI_MODELS=${process.env.GEMINI_MODELS || 'gemini-2.5-flash,gemini-2.5-flash-lite'}\n`);

  const rules = CASES.map(([text], i) => ({ id: `T-${i + 1}`, priority: i, enabled: true, text }));
  const t0 = Date.now();
  let out;
  try {
    out = await compileRuleset({ default: { decision: 'APPROVE', reason: 'NONE' }, rules }, Date.now() + 7000);
  } catch (e) {
    console.log('COMPILE FAILED:', e.message);
    return;
  }
  console.log(`compiled ${rules.length} rules in ${Date.now() - t0} ms\n`);
  let ok = 0;
  out.forEach((c, i) => {
    const got = normUndefined(stable({ when: c.when, decision: c.decision, reason: c.reason, freeze: c.freeze, stop: c.stop }));
    const want = normUndefined(stable(CASES[i][1]));
    if (got === want) { ok++; console.log(`ok   T-${i + 1}`); } else console.log(`DIFF T-${i + 1}\n   got  ${got}\n   want ${want}`);
  });
  console.log(`\n${ok}/${CASES.length} exact`);
})();
