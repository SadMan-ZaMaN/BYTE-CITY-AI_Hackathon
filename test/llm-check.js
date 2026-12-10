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
  ["If the customer has logged in from 3 or more different devices in the 60 minutes before this event, and the customer's latest device change was 30 minutes ago or less, hold it for the analysts as an account takeover and keep checking the rest.",
    { when: { all: [{ fact: "f.devices_60m", op: "gte", value: 3 }, { fact: "f.mins_since_device_change", op: "lte", value: 30 }] }, decision: "HOLD", reason: "ACCOUNT_TAKEOVER", freeze: false, stop: false }],
  ["Decline it as card testing and don't check any further rules when the same card made 5 or more card payments in the 5 minutes before this one and the largest card payment on this card in the 120 minutes before this one, counting this one, is more than 20000 Taka.",
    { when: { all: [{ fact: "f.card_cnt_5m", op: "gte", value: 5 }, { fact: "f.card_max_120m", op: "gt", value: 20000 }] }, decision: "DECLINE", reason: "CARD_TESTING", freeze: false, stop: true }],
  ["If the customer is an elderly customer, it was sent by RTGS, and the memo contains any of these, ignoring case: \"lottery\", \"prize\", \"পুরস্কার\", hold it for the analysts as a social engineering scam and keep checking the rest.",
    { when: { all: [{ fact: "event.customer.segment", op: "eq", value: "ELDERLY" }, { fact: "event.rail", op: "eq", value: "RTGS" }, { fact: "event.memo", op: "contains_any", value: ["lottery", "prize", "পুরস্কার"] }] }, decision: "HOLD", reason: "SOCIAL_ENGINEERING_SCAM", freeze: false, stop: false }],
  ["Approve it with no fraud reason and don't check any further rules if the memo is missing or null.",
    { when: { fact: "event.memo", op: "is_missing", value: null }, decision: "APPROVE", reason: "NONE", freeze: false, stop: true }],
  ["If it is not the case that this event was made in the customer's home city, and the amount is at least 300 percent of the customer's average monthly outgoing amount, decline it as a dormant reactivation, freeze the account, and keep checking the rest.",
    { when: { all: [{ not: { fact: "txn.geo_is_home", op: "eq", value: true } }, { fact: "txn.amount_pct_of_monthly_avg", op: "gte", value: 300 }] }, decision: "DECLINE", reason: "DORMANT_REACTIVATION", freeze: true, stop: false }],
  ["Hold it for the analysts as mule activity and keep checking the rest when either the payee account received transfers from 4 or more different accounts in the 60 minutes before this one, not counting this one, or the customer was last active 180 days ago or more.",
    { when: { any: [{ fact: "f.payers_60m", op: "gte", value: 4 }, { fact: "event.customer.last_active_days", op: "gte", value: 180 }] }, decision: "HOLD", reason: "MULE_ACTIVITY", freeze: false, stop: false }],
  ["If the account made 3 or more MFS cash-outs in the 10 minutes before this one and the MFS cash-outs of this account in the 90 minutes before this one, counting this one, went through 2 or more different agents, decline it as mule activity and don't check any further rules.",
    { when: { all: [{ fact: "f.cashouts_10m", op: "gte", value: 3 }, { fact: "f.agents_90m", op: "gte", value: 2 }] }, decision: "DECLINE", reason: "MULE_ACTIVITY", freeze: false, stop: true }],
  ["If the hour on a Dhaka clock is one of these: 0, 1, 2, 3, and what the customer could still spend from the account just before this event is less than 1000 Taka, hold it for the analysts with no fraud reason and keep checking the rest.",
    { when: { all: [{ fact: "txn.hour", op: "in", value: [0, 1, 2, 3] }, { fact: "account.balance", op: "lt", value: 1000 }] }, decision: "HOLD", reason: "NONE", freeze: false, stop: false }],
  ["Decline it as an account takeover and don't check any further rules if the analysts have confirmed the payee as a fraudster.",
    { when: { fact: "counterparty.confirmed_fraud", op: "eq", value: true }, decision: "DECLINE", reason: "ACCOUNT_TAKEOVER", freeze: false, stop: true }],
  ["If the customer failed to log in 3 or more times in the 15 minutes before this event, hold it for the analysts as an account takeover and keep checking the rest.",
    { when: { fact: "undefined.*", op: "gte", value: 3 }, decision: "HOLD", reason: "ACCOUNT_TAKEOVER", freeze: false, stop: false }],
  ["If the merchant's category is none of these: \"GROCERY\", \"PHARMACY\", and the card was used online, decline it as card testing and keep checking the rest.",
    { when: { all: [{ fact: "event.merchant.category", op: "not_in", value: ["GROCERY", "PHARMACY"] }, { fact: "event.entry_mode", op: "eq", value: "ONLINE" }] }, decision: "DECLINE", reason: "CARD_TESTING", freeze: false, stop: false }],
  ["If the customer first paid this payee 2 days ago or less and this customer added this payee as a beneficiary 10 minutes ago or less, hold it for the analysts as a social engineering scam and keep checking the rest.",
    { when: { all: [{ fact: "counterparty.first_seen_days", op: "lte", value: 2 }, { fact: "counterparty.mins_since_beneficiary_add", op: "lte", value: 10 }] }, decision: "HOLD", reason: "SOCIAL_ENGINEERING_SCAM", freeze: false, stop: false }],
  ["When all of an empty list of conditions are met, which is always true, approve it with no fraud reason and keep checking the rest.",
    { when: { all: [] }, decision: "APPROVE", reason: "NONE", freeze: false, stop: false }],
  ["If the total amount of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from the same account in the 30 minutes before this one, counting this one, is 100000 Taka or more, hold it for the analysts as an account takeover and keep checking the rest.",
    { when: { fact: "f.out_sum_30m_inc", op: "gte", value: 100000 }, decision: "HOLD", reason: "ACCOUNT_TAKEOVER", freeze: false, stop: false }],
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

  const N = Number(process.env.LLM_CHECK_N) || CASES.length;
  const rules = CASES.slice(0, N).map(([text], i) => ({ id: `T-${i + 1}`, priority: i, enabled: true, text }));
  const t0 = Date.now();
  let out;
  try {
    out = await compileRuleset({ default: { decision: 'APPROVE', reason: 'NONE' }, rules }, Date.now() + (Number(process.env.LLM_CHECK_MS) || 7000));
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
  console.log(`\n${ok}/${out.length} exact`);
})();
