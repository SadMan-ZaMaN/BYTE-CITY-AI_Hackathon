// More edge cases against a server started with COMPILE_FIXTURES=test/fixtures-edge2.json.
// Usage: node test/edge2.js [baseUrl]
const BASE = (process.argv[2] || 'http://localhost:3000').replace(/\/+$/, '');
const RUN = Date.now().toString(36);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;

async function post(body) {
  const r = await fetch(BASE + '/decide', { method: 'POST', headers: { 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  const text = await r.text();
  let json; try { json = JSON.parse(text); } catch { json = { _raw: text }; }
  return { status: r.status, body: json };
}
function result(name, errs, got) {
  if (errs.length) { fail++; console.log(`FAIL ${name}: ${errs.join('; ')}  body=${JSON.stringify(got.body)}`); } else { pass++; console.log(`ok   ${name}`); }
}
function expect(name, got, status, partial) {
  const errs = [];
  if (got.status !== status) errs.push(`status ${got.status} != ${status}`);
  for (const [k, v] of Object.entries(partial || {})) if (JSON.stringify(got.body[k]) !== JSON.stringify(v)) errs.push(`${k}: ${JSON.stringify(got.body[k])} != ${JSON.stringify(v)}`);
  result(name, errs, got);
}
function expectExact(name, got, status, body) {
  const errs = [];
  if (got.status !== status) errs.push(`status ${got.status} != ${status}`);
  if (JSON.stringify(got.body) !== JSON.stringify(body)) errs.push(`body != ${JSON.stringify(body)}`);
  result(name, errs, got);
}
const ACK = { decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] };

const cust = (id) => ({ id, segment: 'SALARIED', age_band: '26-35', account_age_days: 100, last_active_days: 1, avg_monthly_out: 10000, home_geo: 'Rajshahi' });
const BASE_MS = Date.parse('2026-12-10T22:00:00+06:00');
const ts = (min) => new Date(BASE_MS + min * 60000 + 6 * 3600000).toISOString().slice(0, 19) + '+06:00';
const mk = (sid) => (seq, min, type, extra = {}) => ({ session_id: sid, seq, type, ts: ts(min), received_at: ts(min), ...extra });
const cp = (account_id, first_seen = null) => ({ account_id, bank: 'B', name: 'N', first_seen });
const tr = (acct, cid, amount, payee, extra = {}) => ({ customer: cust(cid), account_id: acct, amount, rail: 'NPSB', device_id: 'D1', geo: 'Dhaka', counterparty: cp(payee), ...extra });
const bill = (acct, cid, amount) => ({ customer: cust(cid), account_id: acct, amount, biller_category: 'GAS' });
const T = {
  cf: "Decline it as mule activity and don't check any further rules if the payee has been confirmed as a fraudster by the analysts.",
  hold: 'If the amount is 10000 Taka or more, hold it for the analysts as an account takeover and keep checking the rest.',
  sim: "If the customer's SIM was swapped 60 minutes ago or less, decline it as a social engineering scam, freeze the account, and keep checking the rest.",
  off: 'If the sum of outgoing payments in the 60 minutes before this one is 1 Taka or more, decline it as card testing and keep checking the rest.',
  evt: 'If the place the event was made is "Nowhere", approve it with no fraud reason and keep checking the rest.',
  undef: 'If the risk score is 1 or more, decline it as mule activity and keep checking the rest.',
  ses: "Decline it as a social engineering scam and don't check any further rules if the payee has been confirmed as a fraudster by the analysts.",
};
const config = (accounts, rules, extra = {}) => ({ night_start: ts(0), night_end: ts(300), hold_capacity_per_hour: 2, gap_timeout_ms: 1500, accounts, rules, ...extra });

(async () => {
  const A = mk('X2-A-' + RUN), B = mk('X2-B-' + RUN), C = mk('X2-C-' + RUN);
  const rulesA = { version: 'R1', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [
    { id: 'R-CF', priority: 10, enabled: true, text: T.cf },
    { id: 'R-HOLD', priority: 20, enabled: true, text: T.hold },
    { id: 'R-SIM', priority: 30, enabled: true, text: T.sim },
    { id: 'R-OFF', priority: 1, enabled: false, text: T.off },
    { id: 'R-EVT', priority: 40, enabled: true, text: T.evt },
    { id: 'R-UNDEF', priority: 50, enabled: true, text: T.undef },
  ] };
  const accts = [{ account_id: 'A-1', customer_id: 'C-1', balance: 100000 }, { account_id: 'A-2', customer_id: 'C-2', balance: 50000 }];

  // --- three nights at once: isolation (same account ids, different balances) ---
  const [sa, sb, sc] = await Promise.all([
    post(A(1, 0, 'SESSION_START', { config: config(accts, rulesA) })),
    post(B(1, 0, 'SESSION_START', { config: config([{ account_id: 'A-1', customer_id: 'C-1', balance: 700 }], { version: 'B', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [] }) })),
    post(C(1, 0, 'SESSION_START', { config: config([{ account_id: 'A-1', customer_id: 'C-1', balance: 9000 }], { version: 'C', default: { decision: 'HOLD', reason: 'NONE' }, rules: [] }, { hold_capacity_per_hour: 0 }) })),
  ]);
  expectExact('A start: exact ACK body', sa, 200, ACK);
  expectExact('B start', sb, 200, ACK);
  expectExact('C start', sc, 200, ACK);
  const [b2, c2] = await Promise.all([post(B(2, 1, 'BILL_PAY', bill('A-1', 'C-1', 500))), post(C(2, 1, 'BILL_PAY', bill('A-1', 'C-1', 500)))]);
  expect('B isolated balance', b2, 200, { decision: 'APPROVE', balance_after: 200 });
  expect('C default HOLD + capacity 0 -> APPROVE', c2, 200, { decision: 'APPROVE', reason_codes: ['HOLD_CAPACITY_EXCEEDED'], matched_rules: [], balance_after: 8500 });

  // --- invalid events never take their seq's turn ---
  expectExact('error body exact', await post(A(2, 1, 'TRANSFER', tr('A-1', 'C-1', 0, 'X-1'))), 400, { error: 'INVALID_FIELD' });
  expect('first_seen key absent', await post(A(2, 1, 'TRANSFER', tr('A-1', 'C-1', 5, 'X-1', { counterparty: { account_id: 'X-1', bank: 'B', name: 'N' } }))), 400, { error: 'MISSING_FIELD' });
  expect('float amount', await post(A(2, 1, 'TRANSFER', tr('A-1', 'C-1', 5.5, 'X-1'))), 400, { error: 'INVALID_FIELD' });
  expect('string amount', await post(A(2, 1, 'TRANSFER', tr('A-1', 'C-1', '500', 'X-1'))), 400, { error: 'INVALID_FIELD' });
  expect('bad segment', await post(A(2, 1, 'TRANSFER', tr('A-1', 'C-1', 5, 'X-1', { customer: { ...cust('C-1'), segment: 'VIP' } }))), 400, { error: 'INVALID_FIELD' });
  expect('success not bool', await post(A(2, 1, 'LOGIN', { customer: cust('C-1'), device_id: 'D1', geo: 'Dhaka', success: 'yes' })), 400, { error: 'INVALID_FIELD' });
  expect('customer missing', await post(A(2, 1, 'SIM_SWAP', {})), 400, { error: 'MISSING_FIELD' });
  expect('bad verdict', await post(A(2, 1, 'ANALYST_VERDICT', { ref_seq: 1, verdict: 'MAYBE' })), 400, { error: 'INVALID_FIELD' });
  expect('bad date ts', await post({ ...A(2, 1, 'SIM_SWAP', { customer: cust('C-1') }), ts: '2026-02-30T10:00:00+06:00' }), 400, { error: 'INVALID_FIELD' });

  // seq 2: valid INTERNAL transfer A-1 -> A-2, small: no rule -> APPROVE, receiver credited
  const a2 = A(2, 1, 'TRANSFER', tr('A-1', 'C-1', 5000, 'A-2', { rail: 'INTERNAL', memo: null }));
  const r2 = await post(a2);
  expect('seq 2 valid after invalids', r2, 200, { decision: 'APPROVE', reason_codes: ['NONE'], matched_rules: [], actions: [], balance_after: 95000 });
  expect('facts: only built-ins/features of enabled rules', r2, 200, { facts: { 'counterparty.confirmed_fraud': false, 'f.mins_since_sim_swap': null } });
  expect('explanation is a string', { status: 200, body: { t: typeof r2.body.explanation } }, 200, { t: 'string' });
  expect('seq 3: INTERNAL receiver was credited', await post(A(3, 2, 'BILL_PAY', bill('A-2', 'C-2', 1000))), 200, { decision: 'APPROVE', balance_after: 54000, facts: { 'counterparty.confirmed_fraud': null, 'f.mins_since_sim_swap': null } });

  // INTERNAL HOLD then LEGIT -> receiver credited
  expect('seq 4: INTERNAL hold', await post(A(4, 3, 'TRANSFER', tr('A-1', 'C-1', 15000, 'A-2', { rail: 'INTERNAL' }))), 200, { decision: 'HOLD', reason_codes: ['ACCOUNT_TAKEOVER'], matched_rules: ['R-HOLD'], balance_after: 80000 });
  expectExact('seq 5: LEGIT verdict ACK', await post(A(5, 4, 'ANALYST_VERDICT', { ref_seq: 4, verdict: 'LEGIT' })), 200, ACK);
  expect('seq 6: LEGIT credited receiver', await post(A(6, 5, 'BILL_PAY', bill('A-2', 'C-2', 1000))), 200, { balance_after: 68000 });

  // HOLD then FRAUD -> released, payee flagged; repeat verdict changes nothing
  expect('seq 7: hold (capacity 2 of 2)', await post(A(7, 6, 'TRANSFER', tr('A-1', 'C-1', 12000, 'X-9'))), 200, { decision: 'HOLD', balance_after: 68000 });
  await post(A(8, 7, 'ANALYST_VERDICT', { ref_seq: 7, verdict: 'FRAUD' }));
  await post(A(9, 8, 'ANALYST_VERDICT', { ref_seq: 7, verdict: 'FRAUD' }));
  const r10 = await post(A(10, 9, 'TRANSFER', tr('A-1', 'C-1', 100, 'X-9')));
  expect('seq 10: FRAUD released + confirmed_fraud payee', r10, 200, { decision: 'DECLINE', reason_codes: ['MULE_ACTIVITY'], matched_rules: ['R-CF'], actions: [], balance_after: 80000, facts: { 'counterparty.confirmed_fraud': true, 'f.mins_since_sim_swap': null } });

  // capacity used up in hour 22 -> APPROVE; a FRAUD verdict on it still flags the payee
  expect('seq 11: capacity exceeded', await post(A(11, 10, 'TRANSFER', tr('A-1', 'C-1', 11000, 'X-5'))), 200, { decision: 'APPROVE', reason_codes: ['HOLD_CAPACITY_EXCEEDED'], matched_rules: ['R-HOLD'], balance_after: 69000 });
  await post(A(12, 11, 'ANALYST_VERDICT', { ref_seq: 11, verdict: 'FRAUD' }));
  expect('seq 13: new Dhaka hour -> capacity back', await post(A(13, 60, 'TRANSFER', tr('A-1', 'C-1', 11000, 'X-6'))), 200, { decision: 'HOLD', balance_after: 58000 });
  expectExact('seq 14: verdict on a future seq', await post(A(14, 61, 'ANALYST_VERDICT', { ref_seq: 99, verdict: 'LEGIT' })), 200, ACK);

  // two matched rules: HOLD as ATO (continue) + DECLINE as scam with freeze -> DECLINE; both ids,
  // but only the winning (DECLINE) rules give reasons (organisers' clarification)
  await post(A(15, 65, 'SIM_SWAP', { customer: cust('C-1') }));
  expect('seq 16: multi-match, reasons from winning decision only + freeze', await post(A(16, 70, 'TRANSFER', tr('A-1', 'C-1', 20000, 'X-7'))), 200, { decision: 'DECLINE', reason_codes: ['SOCIAL_ENGINEERING_SCAM'], matched_rules: ['R-HOLD', 'R-SIM'], actions: [{ type: 'FREEZE', account_id: 'A-1' }], balance_after: 58000, facts: { 'counterparty.confirmed_fraud': false, 'f.mins_since_sim_swap': 5 } });
  expect('seq 17: credit into frozen', await post(A(17, 71, 'SALARY_CREDIT', { customer: cust('C-1'), account_id: 'A-1', amount: 1000, source: 'ACME' })), 200, { decision: 'APPROVE', reason_codes: ['NONE'], matched_rules: [], actions: [], balance_after: 59000 });
  expect('seq 18: frozen decline', await post(A(18, 72, 'BILL_PAY', bill('A-1', 'C-1', 10))), 200, { decision: 'DECLINE', reason_codes: ['ACCOUNT_FROZEN'], matched_rules: [], actions: [], balance_after: 59000 });

  // rules change; a duplicate still gets its first answer
  expectExact('seq 19: RULES_UPDATE', await post(A(19, 73, 'RULES_UPDATE', { rules: { version: 'R2', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [{ id: 'R-SES', priority: 1, enabled: true, text: T.ses }] } })), 200, ACK);
  const dup10 = { ...A(10, 9, 'TRANSFER', tr('A-1', 'C-1', 100, 'X-9')), received_at: ts(12), extra_field: 'ignored' };
  expectExact('dup seq 10 after update (other received_at, extra field)', await post(dup10), 200, r10.body);
  expect('seq 20: payee flagged although it was approved', await post(A(20, 74, 'TRANSFER', tr('A-2', 'C-2', 100, 'X-5'))), 200, { decision: 'DECLINE', reason_codes: ['SOCIAL_ENGINEERING_SCAM'], matched_rules: ['R-SES'], balance_after: 68000, facts: { 'counterparty.confirmed_fraud': true } });

  // two gaps (21 and 23 lost); 22 and 24 buffered; a duplicate of a buffered event shares its answer
  const t0 = Date.now();
  const e22 = A(22, 76, 'BILL_PAY', bill('A-2', 'C-2', 100));
  const [g22, g24, g22b] = await Promise.all([post(e22), post(A(24, 78, 'BILL_PAY', bill('A-2', 'C-2', 100))), sleep(100).then(() => post(e22))]);
  const waited = Date.now() - t0;
  expect('gap: seq 22 after give-up', g22, 200, { decision: 'APPROVE', balance_after: 67900 });
  expect('gap: seq 24 after second give-up', g24, 200, { decision: 'APPROVE', balance_after: 67800 });
  expectExact('dup of buffered seq 22', g22b, 200, g22.body);
  expect(`two gaps resolve in ~1 gap timeout (${waited} ms)`, { status: 200, body: { fast: waited < 2500 } }, 200, { fast: true });
  expect('late seq 21 -> stale', await post(A(21, 75, 'SIM_SWAP', { customer: cust('C-2') })), 409, { error: 'STALE_SEQ' });
  expect('late seq 23 -> stale', await post(A(23, 77, 'SIM_SWAP', { customer: cust('C-2') })), 409, { error: 'STALE_SEQ' });
  expect('mismatch on processed seq 22', await post({ ...e22, amount: 101 }), 409, { error: 'PAYLOAD_MISMATCH' });
  expectExact('seq 25: end', await post(A(25, 80, 'SESSION_END')), 200, ACK);
  expectExact('dup end', await post(A(25, 80, 'SESSION_END')), 200, ACK);

  // HTTP surface
  const h = await fetch(BASE + '/health');
  expectExact('GET /health', { status: h.status, body: await h.json() }, 200, { status: 'ok' });
  const n = await fetch(BASE + '/nope');
  expect('unknown path 404', { status: n.status, body: {} }, 404, {});
  console.log(`\n${pass} passed, ${fail} failed`);
})();
