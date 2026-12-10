// Rush hour: 30 withdrawals on one account sent at once, in random order.
// Expected: processed in seq order; first 20 approved, last 10 INSUFFICIENT_FUNDS.
// Usage: node test/rush.js [baseUrl]
const BASE = (process.argv[2] || 'http://localhost:3000').replace(/\/+$/, '');
const SID = 'RUSH-' + Date.now().toString(36);
const T0 = Date.parse('2026-12-10T22:00:00+06:00');
const ts = (min) => new Date(T0 + min * 60000 + 6 * 3600000).toISOString().slice(0, 19) + '+06:00';
const cust = { id: 'C-1', segment: 'STUDENT', age_band: '18-25', account_age_days: 50, last_active_days: 0, avg_monthly_out: 0, home_geo: 'Rajshahi' };
const post = (b) => fetch(BASE + '/decide', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then(async (r) => ({ status: r.status, body: await r.json() }));

(async () => {
  const start = await post({ session_id: SID, seq: 1, type: 'SESSION_START', ts: ts(0), received_at: ts(0), config: {
    night_start: ts(0), night_end: ts(300), hold_capacity_per_hour: 5, gap_timeout_ms: 1500,
    accounts: [{ account_id: 'A-1', customer_id: 'C-1', balance: 100000 }],
    rules: { version: 'R', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [] } } });
  console.log('start', start.status, JSON.stringify(start.body));
  const evs = [];
  for (let k = 2; k <= 31; k++) evs.push({ session_id: SID, seq: k, type: 'BILL_PAY', ts: ts(k), received_at: ts(k), customer: cust, account_id: 'A-1', amount: 5000, biller_category: 'ELECTRICITY' });
  evs.sort(() => Math.random() - 0.5);
  const t = Date.now();
  const res = await Promise.all(evs.map((e) => post(e).then((r) => [e.seq, r])));
  let bad = 0;
  for (const [seq, r] of res.sort((a, b) => a[0] - b[0])) {
    const n = seq - 1;
    const want = n <= 20 ? ['APPROVE', 100000 - 5000 * n] : ['DECLINE', 0];
    if (r.body.decision !== want[0] || r.body.balance_after !== want[1]) { bad++; console.log('BAD', seq, JSON.stringify(r.body)); }
  }
  console.log(`${30 - bad}/30 correct in ${Date.now() - t} ms`);
})();
