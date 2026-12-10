// Replays a night file (e.g. Night_Watch_Night_0.json) against a running server and compares
// every graded field. Usage: node test/replay.js <night.json> [baseUrl]
const fs = require('node:fs');

const file = process.argv[2];
const BASE = (process.argv[3] || 'http://localhost:3000').replace(/\/+$/, '');
const night = JSON.parse(fs.readFileSync(file, 'utf8'));
const suffix = '-' + Date.now().toString(36); // fresh session id on every run

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function post(ev) {
  const t0 = Date.now();
  const r = await fetch(BASE + '/decide', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof ev === 'string' ? ev : JSON.stringify(ev),
  });
  const text = await r.text();
  let body;
  try { body = JSON.parse(text); } catch { body = text; }
  return { status: r.status, body, ms: Date.now() - t0 };
}

const FIELDS = ['decision', 'reason_codes', 'matched_rules', 'actions', 'balance_after', 'error'];

function compare(d, got) {
  const errs = [];
  if (got.status !== d.status) errs.push(`status ${got.status} != ${d.status}`);
  const exp = d.body || {};
  for (const f of FIELDS) {
    if (!(f in exp)) continue;
    if (JSON.stringify(got.body[f] ?? null) !== JSON.stringify(exp[f] ?? null)) {
      errs.push(`${f}: got ${JSON.stringify(got.body[f])} want ${JSON.stringify(exp[f])}`);
    }
  }
  if (exp.facts) {
    for (const [k, v] of Object.entries(exp.facts)) {
      const g = got.body.facts ? got.body.facts[k] : undefined;
      if (JSON.stringify(g ?? null) !== JSON.stringify(v)) errs.push(`facts.${k}: got ${JSON.stringify(g)} want ${JSON.stringify(v)}`);
    }
  }
  return errs;
}

(async () => {
  let pass = 0;
  let fail = 0;
  const ds = night.deliveries;
  let i = 0;
  while (i < ds.length) {
    // group consecutive non-"seq" deliveries of the same wave/block and send them concurrently
    const group = [ds[i]];
    if (ds[i].wave !== 'seq') {
      while (i + group.length < ds.length && ds[i + group.length].wave === ds[i].wave && ds[i + group.length].block === ds[i].block) {
        group.push(ds[i + group.length]);
      }
    }
    i += group.length;
    const results = await Promise.all(group.map(async (d, k) => {
      await sleep(k * 30);
      const ev = typeof d.event === 'object' && d.event ? { ...d.event, session_id: d.event.session_id + suffix } : d.event;
      return [d, await post(ev)];
    }));
    for (const [d, got] of results) {
      const errs = compare(d, got);
      const label = `seq ${d.event && d.event.seq} ${d.event && d.event.type} (${got.ms} ms)`;
      if (errs.length) {
        fail++;
        console.log(`FAIL ${label}\n   ${errs.join('\n   ')}\n   body: ${JSON.stringify(got.body)}`);
      } else {
        pass++;
        console.log(`ok   ${label}`);
      }
    }
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exitCode = fail ? 1 : 0;
})();
