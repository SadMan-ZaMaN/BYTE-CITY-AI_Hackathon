// Bank mechanics and the decision pipeline (Problem Statement 10).
const { factGetter, isReportable } = require('./facts');
const { runRules, factsOf } = require('./rules');
const { compileRuleset } = require('./compiler');
const { MONEY_IN, MONEY_OUT } = require('./validate');

const ACK = () => ({ decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] });
const ok = (body) => ({ status: 200, body });

function newSession(ev) {
  const cfg = ev.config;
  const accounts = new Map();
  for (const a of cfg.accounts) accounts.set(a.account_id, { available: a.balance, customer_id: a.customer_id });
  return {
    id: ev.session_id,
    config: cfg,
    accounts,
    ruleset: { default: cfg.rules.default || { decision: 'APPROVE', reason: 'NONE' }, rules: [], facts: [] },
    frozen: new Set(),
    fraudPayees: new Set(),
    holds: new Map(), // seq -> { account_id, amount, open, internalTo }
    holdUsed: new Map(), // Dhaka hour -> count
    history: [], // processed clean events, seq order
    bySeq: new Map(), // seq -> processed clean event
    responses: new Map(), // seq -> { status, body, key }
    pending: new Map(), // seq -> { ev, key, promise, resolve }
    nextSeq: 1,
    busy: false,
    gapTimer: null,
    gapMs: cfg.gap_timeout_ms,
    ended: false,
    rulesVer: 0,
    rulesPending: null,
    lastSeen: Date.now(),
  };
}

// Compiles a ruleset JSON into the live form, or throws.
async function buildRuleset(rulesJson, deadline) {
  const compiled = await compileRuleset(rulesJson, deadline);
  const rules = compiled
    .filter((r) => r.enabled)
    .sort((a, b) => a.priority - b.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const facts = new Set();
  for (const r of rules) for (const f of factsOf(r.when)) if (isReportable(f)) facts.add(f);
  return { default: rulesJson.default, rules, facts: [...facts] };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BACKGROUND_COMPILE_MS = 60000;

// The expected answer to a ruleset event is always the ACK (Rule Language 1.8), so we answer ACK
// within the time limit and, if Gemini is slow or rate-limited, keep compiling in the background.
// Until the new ruleset is ready, the previous one stays in force.
async function applyRules(s, rulesJson, deadline) {
  const ver = ++s.rulesVer;
  const p = buildRuleset(rulesJson, Date.now() + BACKGROUND_COMPILE_MS)
    .then((rs) => {
      if (ver === s.rulesVer) s.ruleset = rs;
    })
    .catch((e) => console.error(`[${s.id}] compile failed: ${e.message}`))
    .finally(() => {
      if (s.rulesPending === p) s.rulesPending = null;
    });
  s.rulesPending = p;
  await Promise.race([p, sleep(Math.max(0, deadline - Date.now() - 300))]);
  return ok(ACK());
}

function dhakaHourKey(ms) {
  return new Date(ms + 6 * 3600 * 1000).toISOString().slice(0, 13);
}

function money(decision, reasons, ev, acct, extra = {}) {
  return {
    decision,
    reason_codes: reasons,
    matched_rules: extra.matched || [],
    actions: extra.actions || [],
    balance_after: acct.available,
    facts: extra.facts || {},
    explanation: extra.explanation,
  };
}

async function moneyOut(s, ev, deadline) {
  const acct = s.accounts.get(ev.account_id);
  if (s.frozen.has(ev.account_id)) {
    return money('DECLINE', ['ACCOUNT_FROZEN'], ev, acct, { explanation: `DECLINE: account ${ev.account_id} is frozen.` });
  }
  if (acct.available < ev.amount) {
    return money('DECLINE', ['INSUFFICIENT_FUNDS'], ev, acct, {
      explanation: `DECLINE: available balance ${acct.available} is lower than amount ${ev.amount}.`,
    });
  }

  // Step 4: rule engine (waits for a ruleset still being compiled, up to this request's deadline)
  if (s.rulesPending) await Promise.race([s.rulesPending, sleep(Math.max(0, deadline - Date.now() - 300))]);
  const get = factGetter({ ev, history: s.history, session: s, balanceBefore: acct.available });
  const res = runRules(s.ruleset, get);
  let decision = res.decision;
  let reasons = res.reasons;
  const matchedIds = res.matched.map((r) => r.id);
  const facts = {};
  for (const f of s.ruleset.facts) {
    const v = get(f);
    facts[f] = v === undefined ? null : v;
  }

  // Step 5: hold capacity
  let capNote = '';
  if (decision === 'HOLD') {
    const hk = dhakaHourKey(ev.tsMs);
    const used = s.holdUsed.get(hk) || 0;
    if (used >= s.config.hold_capacity_per_hour) {
      decision = 'APPROVE';
      reasons = ['HOLD_CAPACITY_EXCEEDED'];
      capNote = ' Hold capacity for this hour is used up, so it is approved.';
    } else {
      s.holdUsed.set(hk, used + 1);
    }
  }

  // Step 6: freeze
  const actions = [];
  if (decision === 'DECLINE' && res.matched.some((r) => r.decision === 'DECLINE' && r.freeze)) {
    actions.push({ type: 'FREEZE', account_id: ev.account_id });
    s.frozen.add(ev.account_id);
  }

  // Step 7: apply money effect
  const internalTo = ev.type === 'TRANSFER' && ev.rail === 'INTERNAL' ? ev.counterparty.account_id : null;
  if (decision === 'APPROVE') {
    acct.available -= ev.amount;
    if (internalTo) s.accounts.get(internalTo).available += ev.amount;
  } else if (decision === 'HOLD') {
    acct.available -= ev.amount;
    s.holds.set(ev.seq, { account_id: ev.account_id, amount: ev.amount, open: true, internalTo });
  }

  const factText = Object.entries(facts).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(', ');
  const by = matchedIds.length ? `by ${matchedIds.join(', ')}` : 'by default (no rule matched)';
  const explanation = `${decision} ${by} (${reasons.join(', ')});${capNote}${factText ? ' facts: ' + factText + '.' : ''}`;
  return money(decision, reasons, ev, acct, { matched: matchedIds, actions, facts, explanation });
}

function verdict(s, ev) {
  const hold = s.holds.get(ev.ref_seq);
  if (hold && hold.open) {
    hold.open = false;
    if (ev.verdict === 'FRAUD') s.accounts.get(hold.account_id).available += hold.amount;
    else if (hold.internalTo) s.accounts.get(hold.internalTo).available += hold.amount;
  }
  const ref = s.bySeq.get(ev.ref_seq);
  if (ev.verdict === 'FRAUD' && ref && ref.type === 'TRANSFER' && ref.seq < ev.seq) {
    s.fraudPayees.add(ref.counterparty.account_id);
  }
}

// Processes one event in seq order. Returns { status, body }.
async function processEvent(s, ev, deadline) {
  let res;
  switch (ev.type) {
    case 'SESSION_START':
      res = await applyRules(s, ev.config.rules, deadline);
      break;
    case 'RULES_UPDATE':
      res = await applyRules(s, ev.rules, deadline);
      break;
    case 'SESSION_END':
      s.ended = true;
      res = ok(ACK());
      break;
    case 'ANALYST_VERDICT':
      verdict(s, ev);
      res = ok(ACK());
      break;
    default:
      if (MONEY_IN.has(ev.type)) {
        const acct = s.accounts.get(ev.account_id);
        acct.available += ev.amount;
        res = ok(money('APPROVE', ['NONE'], ev, acct, { explanation: `APPROVE: incoming ${ev.amount} credited.` }));
      } else if (MONEY_OUT.has(ev.type)) {
        res = ok(await moneyOut(s, ev, deadline));
      } else {
        res = ok(ACK());
      }
  }
  s.history.push(ev);
  s.bySeq.set(ev.seq, ev);
  return res;
}

module.exports = { newSession, processEvent };
