// Facts a rule can read (Rule Language 1.5, 1.6 and the keyword table).
// Every getter returns undefined for a missing value.

const OUT = ['TRANSFER', 'MFS_CASHOUT', 'CARD_TXN', 'BILL_PAY'];
const MONEY_OUT = new Set(OUT);
const MIN = 60000;
const DHAKA_OFFSET = 6 * 3600 * 1000;

// event.* keywords defined by the keyword table. Anything else is missing.
const EVENT_KEYS = new Set([
  'type', 'amount', 'account_id', 'customer.id', 'customer.segment', 'customer.age_band',
  'customer.account_age_days', 'customer.last_active_days', 'customer.avg_monthly_out', 'customer.home_geo',
  'geo', 'device_id', 'rail', 'memo', 'counterparty.account_id', 'counterparty.bank', 'counterparty.name',
  'counterparty.first_seen', 'agent_id', 'card_id', 'merchant.id', 'merchant.category', 'merchant.country',
  'entry_mode', 'biller_category', 'source', 'source_country', 'success', 'old_device_id', 'new_device_id',
  'method', 'beneficiary.account_id', 'beneficiary.bank', 'beneficiary.name', 'ref_seq', 'verdict',
]);

function getPath(obj, path) {
  let cur = obj;
  for (const k of path.split('.')) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = cur[k];
  }
  return cur === null ? undefined : cur;
}

// Keys shared between the current event and past events.
const KEYS = {
  account: (e) => e.account_id,
  customer: (e) => (e.customer ? e.customer.id : undefined),
  card: (e) => e.card_id,
  device: (e) => e.device_id,
  payee: (e) => (e.counterparty ? e.counterparty.account_id : undefined),
};

const failed = (e) => e.success === false;
const F = {};
const def = (name, spec) => { F[name] = spec; };

def('f.agents_90m', { types: ['MFS_CASHOUT'], key: 'account', win: 90, agg: 'distinct', field: 'agent_id', inc: true });
def('f.bills_20m', { types: ['BILL_PAY'], key: 'account', win: 20, agg: 'count' });
def('f.card_30m', { types: ['CARD_TXN'], key: 'card', win: 30, agg: 'count' });
def('f.card_cnt_5m', { types: ['CARD_TXN'], key: 'card', win: 5, agg: 'count' });
def('f.card_count_10m', { types: ['CARD_TXN'], key: 'card', win: 10, agg: 'count' });
def('f.card_max_120m', { types: ['CARD_TXN'], key: 'card', win: 120, agg: 'max', inc: true });
def('f.card_max_30m', { types: ['CARD_TXN'], key: 'card', win: 30, agg: 'max' });
def('f.card_txn_15m', { types: ['CARD_TXN'], key: 'card', win: 15, agg: 'count' });
def('f.cash_count_60m', { types: ['MFS_CASHOUT'], key: 'customer', win: 60, agg: 'count' });
def('f.cash_max_45m', { types: ['MFS_CASHOUT'], key: 'account', win: 45, agg: 'max' });
def('f.cashouts_10m', { types: ['MFS_CASHOUT'], key: 'account', win: 10, agg: 'count' });
def('f.cp_senders_30m', { types: ['TRANSFER'], key: 'payee', win: 30, agg: 'distinct', field: 'account_id', inc: true });
def('f.cust_amt_60m', { types: ['TRANSFER', 'LOGIN'], key: 'customer', win: 60, agg: 'sum' });
def('f.dev_big_60m', { types: ['TRANSFER', 'MFS_CASHOUT'], key: 'device', win: 60, agg: 'count', filter: (e) => typeof e.amount === 'number' && e.amount >= 10000 });
def('f.dev_fail_30m', { types: ['LOGIN'], key: 'device', win: 30, agg: 'count', filter: failed });
def('f.dev_people_60m', { types: ['LOGIN', 'TRANSFER'], key: 'device', win: 60, agg: 'distinct', field: 'customer.id' });
def('f.devices_60m', { types: ['LOGIN'], key: 'customer', win: 60, agg: 'distinct', field: 'device_id' });
def('f.failed_25m', { types: ['LOGIN'], key: 'customer', win: 25, agg: 'count', filter: failed });
for (const n of [20, 30, 45, 60]) def(`f.failed_logins_${n}m`, { types: ['LOGIN'], key: 'customer', win: n, agg: 'count', filter: failed });
def('f.last_memo', { types: ['TRANSFER'], key: 'account', agg: 'latest', field: 'memo' });
def('f.last_out_memo', { types: ['TRANSFER', 'MFS_CASHOUT'], key: 'account', agg: 'latest', field: 'memo' });
def('f.last_reset_method', { types: ['PASSWORD_RESET'], key: 'customer', agg: 'latest', field: 'method' });
def('f.mins_since_device_change', { types: ['DEVICE_CHANGE'], key: 'customer', agg: 'since' });
def('f.mins_since_fail', { types: ['LOGIN'], key: 'customer', agg: 'since', filter: failed });
def('f.mins_since_login', { types: ['LOGIN'], key: 'customer', agg: 'since', filter: (e) => e.success === true });
def('f.mins_since_out', { types: OUT, key: 'account', agg: 'since' });
def('f.mins_since_reset', { types: ['PASSWORD_RESET'], key: 'customer', agg: 'since' });
def('f.mins_since_sim_swap', { types: ['SIM_SWAP'], key: 'customer', agg: 'since' });
def('f.new_device', { types: ['DEVICE_CHANGE'], key: 'customer', agg: 'latest', field: 'new_device_id' });
def('f.out_cnt_60m', { types: OUT, key: 'account', win: 60, agg: 'count' });
for (const n of [10, 15, 20, 25, 30]) def(`f.out_count_${n}m`, { types: OUT, key: 'account', win: n, agg: 'count' });
def('f.out_new_sum_90m', { types: ['TRANSFER'], key: 'account', win: 90, agg: 'sum', filter: (e) => !e.counterparty || e.counterparty.first_seen === null || e.counterparty.first_seen === undefined });
def('f.out_sum_30m_inc', { types: OUT, key: 'account', win: 30, agg: 'sum', inc: true });
for (const n of [15, 30, 60, 90]) def(`f.out_sum_${n}m`, { types: OUT, key: 'account', win: n, agg: 'sum' });
def('f.payers_60m', { types: ['TRANSFER'], key: 'payee', win: 60, agg: 'distinct', field: 'account_id' });
def('f.senders_15m', { types: ['TRANSFER'], key: 'payee', win: 15, agg: 'distinct', field: 'account_id', inc: true });
def('f.senders_to_cp_60m', { types: ['TRANSFER'], key: 'payee', win: 60, agg: 'distinct', field: 'account_id', inc: true });
def('f.small_card_10m', { types: ['CARD_TXN'], key: 'card', win: 10, agg: 'count', filter: (e) => typeof e.amount === 'number' && e.amount <= 100 });
def('f.tr_max_60m', { types: ['TRANSFER'], key: 'account', win: 60, agg: 'max' });

const BUILTINS = new Set([
  'account.balance', 'txn.hour', 'txn.geo_is_home', 'txn.amount_pct_of_monthly_avg', 'counterparty.is_new',
  'counterparty.first_seen_days', 'counterparty.confirmed_fraud', 'counterparty.mins_since_beneficiary_add',
]);

// Keywords that are reported in `facts` (features + built-ins, never event.*).
const isReportable = (name) => BUILTINS.has(name) || Object.prototype.hasOwnProperty.call(F, name);

const typedKey = (v) => typeof v + ':' + String(v);

function computeFeature(spec, ctx) {
  const ev = ctx.ev;
  const keyFn = KEYS[spec.key];
  const keyVal = keyFn(ev);
  if (keyVal === undefined || keyVal === null) return undefined;
  const t = ev.tsMs;
  const lo = spec.win !== undefined ? t - spec.win * MIN : -Infinity;
  const types = spec.types;
  const hits = [];
  for (const h of ctx.history) {
    if (!types.includes(h.type)) continue;
    if (h.tsMs < lo || h.tsMs > t) continue;
    if (keyFn(h) !== keyVal) continue;
    if (spec.filter && !spec.filter(h)) continue;
    hits.push(h);
  }
  if (spec.inc && types.includes(ev.type) && (!spec.filter || spec.filter(ev))) hits.push(ev);

  switch (spec.agg) {
    case 'count':
      return hits.length;
    case 'sum': {
      let s = 0;
      for (const h of hits) if (typeof h.amount === 'number') s += h.amount;
      return s;
    }
    case 'max': {
      let m;
      for (const h of hits) if (typeof h.amount === 'number' && (m === undefined || h.amount > m)) m = h.amount;
      return m;
    }
    case 'distinct': {
      const set = new Set();
      for (const h of hits) {
        const v = getPath(h, spec.field);
        if (v !== undefined) set.add(typedKey(v));
      }
      return set.size;
    }
    case 'latest': {
      if (!hits.length) return undefined;
      return getPath(hits[hits.length - 1], spec.field);
    }
    case 'since': {
      if (!hits.length) return undefined;
      return Math.floor((t - hits[hits.length - 1].tsMs) / MIN);
    }
    default:
      return undefined;
  }
}

function dhakaDayNumber(ms) {
  return Math.floor((ms + DHAKA_OFFSET) / 86400000);
}

function builtin(name, ctx) {
  const ev = ctx.ev;
  const out = MONEY_OUT.has(ev.type);
  const tr = ev.type === 'TRANSFER';
  switch (name) {
    case 'account.balance':
      return out ? ctx.balanceBefore : undefined;
    case 'txn.hour':
      return out ? new Date(ev.tsMs + DHAKA_OFFSET).getUTCHours() : undefined;
    case 'txn.geo_is_home':
      return out && typeof ev.geo === 'string' ? ev.geo === ev.customer.home_geo : undefined;
    case 'txn.amount_pct_of_monthly_avg': {
      if (!out) return undefined;
      const avg = Math.max(1, ev.customer.avg_monthly_out);
      return Number((BigInt(ev.amount) * 100n) / BigInt(avg));
    }
    case 'counterparty.is_new':
      return tr ? ev.counterparty.first_seen === null : undefined;
    case 'counterparty.first_seen_days': {
      if (!tr || ev.counterparty.first_seen === null) return undefined;
      const fs = Math.floor(Date.parse(ev.counterparty.first_seen + 'T00:00:00Z') / 86400000);
      return dhakaDayNumber(ev.tsMs) - fs;
    }
    case 'counterparty.confirmed_fraud':
      return tr ? ctx.session.fraudPayees.has(ev.counterparty.account_id) : undefined;
    case 'counterparty.mins_since_beneficiary_add': {
      if (!tr) return undefined;
      const cust = ev.customer.id;
      const payee = ev.counterparty.account_id;
      let last;
      for (const h of ctx.history) {
        if (h.type === 'BENEFICIARY_ADD' && h.customer.id === cust && h.beneficiary.account_id === payee) last = h;
      }
      return last ? Math.floor((ev.tsMs - last.tsMs) / MIN) : undefined;
    }
    default:
      return undefined;
  }
}

// Returns a memoised fact getter for one event.
function factGetter(ctx) {
  const memo = new Map();
  return (name) => {
    if (memo.has(name)) return memo.get(name);
    let v;
    if (typeof name !== 'string') v = undefined;
    else if (name.startsWith('event.')) {
      const p = name.slice(6);
      v = EVENT_KEYS.has(p) ? getPath(ctx.ev, p) : undefined;
    } else if (BUILTINS.has(name)) v = builtin(name, ctx);
    else if (Object.prototype.hasOwnProperty.call(F, name)) v = computeFeature(F[name], ctx);
    else v = undefined;
    memo.set(name, v);
    return v;
  };
}

module.exports = { factGetter, isReportable, FEATURES: F, BUILTINS, EVENT_KEYS };
