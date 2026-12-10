// Edge-case checks against a running server started with COMPILE_FIXTURES=test/fixtures-edge.json.
// Usage: node test/edge.js [baseUrl]
const BASE = (process.argv[2] || 'http://localhost:3000').replace(/\/+$/, '');
const SID = 'E-' + Date.now().toString(36);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;

async function post(body) {
  const r = await fetch(BASE + '/decide', { method: 'POST', headers: { 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
}
function expect(name, got, status, partial) {
  const errs = [];
  if (got.status !== status) errs.push(`status ${got.status} != ${status}`);
  for (const [k, v] of Object.entries(partial || {})) if (JSON.stringify(got.body[k]) !== JSON.stringify(v)) errs.push(`${k}: ${JSON.stringify(got.body[k])} != ${JSON.stringify(v)}`);
  if (errs.length) { fail++; console.log(`FAIL ${name}: ${errs.join('; ')}  body=${JSON.stringify(got.body)}`); } else { pass++; console.log(`ok   ${name}`); }
}

const cust = (id) => ({ id, segment: 'SALARIED', age_band: '26-35', account_age_days: 100, last_active_days: 1, avg_monthly_out: 10000, home_geo: 'Rajshahi' });
const BASE_MS = Date.parse("2026-12-10T22:00:00+06:00");
const ts = (min) => new Date(BASE_MS + min * 60000 + 6 * 3600000).toISOString().slice(0, 19) + "+06:00";
let seq = 0;
const env = (type, extra, min) => ({ session_id: SID, seq: ++seq, type, ts: ts(min ?? seq), received_at: ts(min ?? seq), ...extra });
const transfer = (acct, cid, amount, extra = {}) => ({ customer: cust(cid), account_id: acct, amount, rail: 'NPSB', device_id: 'D1', geo: 'Dhaka', counterparty: { account_id: 'X-1', bank: 'B', name: 'N', first_seen: null }, ...extra });

(async () => {
  expect('malformed json', await post('{"a":'), 400, { error: 'MALFORMED_JSON' });
  expect('array body', await post('[1]'), 400, { error: 'MALFORMED_JSON' });
  expect('unknown session', await post({ session_id: 'nope', seq: 2, type: 'SIM_SWAP', ts: ts(1), received_at: ts(1), customer: cust('C-1') }), 400, { error: 'UNKNOWN_SESSION' });

  const start = env('SESSION_START', { config: { night_start: ts(0), night_end: ts(300), hold_capacity_per_hour: 1, gap_timeout_ms: 1500,
    accounts: [{ account_id: 'A-1', customer_id: 'C-1', balance: 100000 }, { account_id: 'A-2', customer_id: 'C-2', balance: 5000 }],
    rules: { version: 'E', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [
      { id: 'R-BIG', priority: 10, enabled: true, text: "Decline it as mule activity, freeze the account, and don't check any further rules if the amount is 50000 Taka or more." },
      { id: 'R-MID', priority: 20, enabled: true, text: "If the amount is 10000 Taka or more, hold it for the analysts as an account takeover and keep checking the rest." },
      { id: 'R-OFF', priority: 5, enabled: false, text: 'Decline it as card testing and keep checking the rest if the amount is 1 Taka or more.' },
    ] } } }, 0);
  expect('session start', await post(start), 200, { decision: 'ACK' });
  expect('duplicate session start', await post(start), 200, { decision: 'ACK' });

  expect('unknown type', await post({ ...env('NOPE', {}), seq: 99 }), 400, { error: 'UNKNOWN_TYPE' }); seq--;
  expect('missing field', await post({ ...env('TRANSFER', transfer('A-1', 'C-1', 100)), amount: null }), 400, { error: 'MISSING_FIELD' }); seq--;
  expect('invalid amount', await post(env('TRANSFER', transfer('A-1', 'C-1', -5))), 400, { error: 'INVALID_FIELD' }); seq--;
  expect('invalid rail', await post(env('TRANSFER', transfer('A-1', 'C-1', 5, { rail: 'SWIFT' }))), 400, { error: 'INVALID_FIELD' }); seq--;
  expect('bad ts', await post({ ...env('SIM_SWAP', { customer: cust('C-1') }), ts: '2026-12-10 23:00' }), 400, { error: 'INVALID_FIELD' }); seq--;
  expect('unknown account', await post(env('TRANSFER', transfer('A-9', 'C-1', 5))), 400, { error: 'UNKNOWN_ACCOUNT' }); seq--;
  expect('unknown internal cp', await post(env('TRANSFER', transfer('A-1', 'C-1', 5, { rail: 'INTERNAL', counterparty: { account_id: 'A-77', bank: 'B', name: 'N', first_seen: null } }))), 400, { error: 'UNKNOWN_ACCOUNT' }); seq--;

  // seq 2: mid amount -> HOLD (capacity 1)
  const t2 = env('TRANSFER', transfer('A-1', 'C-1', 20000));
  expect('hold', await post(t2), 200, { decision: 'HOLD', reason_codes: ['ACCOUNT_TAKEOVER'], matched_rules: ['R-MID'], balance_after: 80000 });
  expect('duplicate replay', await post(t2), 200, { decision: 'HOLD', balance_after: 80000 });
  expect('payload mismatch', await post({ ...t2, amount: 1 }), 409, { error: 'PAYLOAD_MISMATCH' });
  // seq 3: second hold in same hour -> capacity exceeded -> APPROVE
  expect('capacity exceeded', await post(env('TRANSFER', transfer('A-1', 'C-1', 20000))), 200, { decision: 'APPROVE', reason_codes: ['HOLD_CAPACITY_EXCEEDED'], matched_rules: ['R-MID'], balance_after: 60000 });
  // seq 4: verdict FRAUD on seq 2 -> release 20000; payee confirmed fraud
  expect('verdict', await post(env('ANALYST_VERDICT', { ref_seq: 2, verdict: 'FRAUD' })), 200, { decision: 'ACK' });
  // seq 5: insufficient funds on A-2
  expect('insufficient', await post(env('BILL_PAY', { customer: cust('C-2'), account_id: 'A-2', amount: 6000, biller_category: 'GAS' })), 200, { decision: 'DECLINE', reason_codes: ['INSUFFICIENT_FUNDS'], matched_rules: [], balance_after: 5000 });
  // seq 6: salary credit
  expect('credit', await post(env('SALARY_CREDIT', { customer: cust('C-1'), account_id: 'A-1', amount: 1000, source: 'ACME' })), 200, { decision: 'APPROVE', balance_after: 81000 });
  // seq 7: big -> DECLINE + FREEZE
  expect('decline freeze', await post(env('TRANSFER', transfer('A-1', 'C-1', 60000))), 200, { decision: 'DECLINE', reason_codes: ['MULE_ACTIVITY'], matched_rules: ['R-BIG'], actions: [{ type: 'FREEZE', account_id: 'A-1' }], balance_after: 81000 });
  // seq 8 lost; seq 9 arrives -> waits gap timeout, then frozen decline
  seq++;
  const t9 = env('MFS_CASHOUT', { customer: cust('C-1'), account_id: 'A-1', amount: 10, agent_id: 'AG', geo: 'Dhaka' });
  const p9 = post(t9);
  await sleep(200);
  const t0 = Date.now();
  expect('after gap: frozen', await p9, 200, { decision: 'DECLINE', reason_codes: ['ACCOUNT_FROZEN'], balance_after: 81000 });
  console.log(`     (gap wait ~${Date.now() - t0 + 200} ms)`);
  expect('late seq 8 -> stale', await post({ session_id: SID, seq: 8, type: 'SIM_SWAP', ts: ts(8), received_at: ts(8), customer: cust('C-1') }), 409, { error: 'STALE_SEQ' });
  // out-of-order: 11 before 10
  const e10 = env('SIM_SWAP', { customer: cust('C-2') });
  const e11 = env('REMITTANCE_IN', { customer: cust('C-1'), account_id: 'A-1', amount: 500, source_country: 'MY' });
  const [r11, r10] = await Promise.all([post(e11), sleep(50).then(() => post(e10))]);
  expect('ooo 10', r10, 200, { decision: 'ACK' });
  expect('ooo 11 credit into frozen', r11, 200, { decision: 'APPROVE', balance_after: 81500 });
  expect('end', await post(env('SESSION_END', {})), 200, { decision: 'ACK' });
  console.log(`\n${pass} passed, ${fail} failed`);
})();
