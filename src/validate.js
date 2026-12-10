// Request validation (Problem Statement 7 and 8.4).
// Returns a "clean" event that holds only the fields the spec defines for its type;
// unknown extra fields are ignored everywhere (7.2).

class ApiError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

const MONEY_IN = new Set(['SALARY_CREDIT', 'REMITTANCE_IN']);
const MONEY_OUT = new Set(['TRANSFER', 'MFS_CASHOUT', 'CARD_TXN', 'BILL_PAY']);

const SEGMENTS = ['STUDENT', 'SALARIED', 'BUSINESS', 'ELDERLY', 'EXPAT_FAMILY', 'GENERAL'];
const AGE_BANDS = ['18-25', '26-35', '36-45', '46-59', '60+'];
const RAILS = ['NPSB', 'BEFTN', 'RTGS', 'INTERNAL'];
const ENTRY_MODES = ['ONLINE', 'POS'];
const VERDICTS = ['FRAUD', 'LEGIT'];

// Field kinds per event type, in the order of section 7.3.
const C = 'customer';
const TYPE_FIELDS = {
  ANALYST_VERDICT: [['ref_seq', 'posint'], ['verdict', VERDICTS]],
  BENEFICIARY_ADD: [[C, C], ['beneficiary', 'beneficiary']],
  BILL_PAY: [[C, C], ['account_id', 'str'], ['amount', 'amount'], ['biller_category', 'str']],
  CARD_TXN: [[C, C], ['account_id', 'str'], ['amount', 'amount'], ['card_id', 'str'], ['merchant', 'merchant'], ['entry_mode', ENTRY_MODES]],
  DEVICE_CHANGE: [[C, C], ['old_device_id', 'str'], ['new_device_id', 'str']],
  LOGIN: [[C, C], ['device_id', 'str'], ['geo', 'str'], ['success', 'bool']],
  MFS_CASHOUT: [[C, C], ['account_id', 'str'], ['amount', 'amount'], ['agent_id', 'str'], ['geo', 'str'], ['memo', 'memo']],
  PASSWORD_RESET: [[C, C], ['device_id', 'str'], ['method', 'str']],
  REMITTANCE_IN: [[C, C], ['account_id', 'str'], ['amount', 'amount'], ['source_country', 'str']],
  RULES_UPDATE: [['rules', 'object']],
  SALARY_CREDIT: [[C, C], ['account_id', 'str'], ['amount', 'amount'], ['source', 'str']],
  SESSION_END: [],
  SESSION_START: [['config', 'config']],
  SIM_SWAP: [[C, C]],
  TRANSFER: [[C, C], ['account_id', 'str'], ['amount', 'amount'], ['rail', RAILS], ['device_id', 'str'], ['geo', 'str'], ['counterparty', 'counterparty'], ['memo', 'memo']],
};

const BLOCKS = {
  customer: [['id', 'str'], ['segment', SEGMENTS], ['age_band', AGE_BANDS], ['account_age_days', 'nonneg'], ['last_active_days', 'nonneg'], ['avg_monthly_out', 'nonneg'], ['home_geo', 'str']],
  counterparty: [['account_id', 'str'], ['bank', 'str'], ['name', 'str'], ['first_seen', 'date_or_null']],
  beneficiary: [['account_id', 'str'], ['bank', 'str'], ['name', 'str']],
  merchant: [['id', 'str'], ['category', 'str'], ['country', 'str']],
};

const TS_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(Z|[+-]\d{2}:\d{2})$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function validDate(y, m, d) {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

// Returns epoch ms or NaN.
function parseTs(v) {
  if (typeof v !== 'string') return NaN;
  const m = TS_RE.exec(v);
  if (!m) return NaN;
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number);
  if (!validDate(y, mo, d) || h > 23 || mi > 59 || s > 59) return NaN;
  const off = m[7];
  if (off !== 'Z') {
    const oh = Number(off.slice(1, 3));
    const om = Number(off.slice(4, 6));
    if (oh > 23 || om > 59) return NaN;
  }
  return Date.parse(v);
}

function isDate(v) {
  if (typeof v !== 'string') return false;
  const m = DATE_RE.exec(v);
  return !!m && validDate(Number(m[1]), Number(m[2]), Number(m[3]));
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const missing = () => new ApiError(400, 'MISSING_FIELD');
const invalid = () => new ApiError(400, 'INVALID_FIELD');

// Validates obj[name] against kind; returns the clean value (undefined = leave out).
function check(obj, name, kind) {
  const v = obj[name];
  if (kind === 'memo') {
    if (v === undefined || v === null) return undefined;
    if (typeof v !== 'string') throw invalid();
    return v;
  }
  if (kind === 'date_or_null') {
    if (!(name in obj)) throw missing(); // the key itself is required
    if (v === null) return null;
    if (!isDate(v)) throw invalid();
    return v;
  }
  if (v === undefined || v === null) throw missing();
  if (Array.isArray(kind)) {
    if (!kind.includes(v)) throw invalid();
    return v;
  }
  switch (kind) {
    case 'str':
      if (typeof v !== 'string') throw invalid();
      return v;
    case 'bool':
      if (typeof v !== 'boolean') throw invalid();
      return v;
    case 'amount':
    case 'posint':
      if (!Number.isInteger(v) || v <= 0) throw invalid();
      return v;
    case 'nonneg':
      if (!Number.isInteger(v) || v < 0) throw invalid();
      return v;
    case 'int':
      if (!Number.isInteger(v)) throw invalid();
      return v;
    case 'ts':
      if (Number.isNaN(parseTs(v))) throw invalid();
      return v;
    case 'object':
      if (!isObj(v)) throw invalid();
      return v;
    case 'config':
      return checkConfig(v);
    default: {
      // nested block
      if (!isObj(v)) throw invalid();
      const out = {};
      for (const [f, k] of BLOCKS[kind]) {
        const cv = check(v, f, k);
        if (cv !== undefined) out[f] = cv;
      }
      return out;
    }
  }
}

function checkConfig(v) {
  if (!isObj(v)) throw invalid();
  const out = {
    night_start: check(v, 'night_start', 'ts'),
    night_end: check(v, 'night_end', 'ts'),
    hold_capacity_per_hour: check(v, 'hold_capacity_per_hour', 'nonneg'),
    gap_timeout_ms: check(v, 'gap_timeout_ms', 'nonneg'),
  };
  const accts = v.accounts;
  if (accts === undefined || accts === null) throw missing();
  if (!Array.isArray(accts)) throw invalid();
  out.accounts = accts.map((a) => {
    if (!isObj(a)) throw invalid();
    return {
      account_id: check(a, 'account_id', 'str'),
      customer_id: check(a, 'customer_id', 'str'),
      balance: check(a, 'balance', 'int'),
    };
  });
  out.rules = check(v, 'rules', 'object');
  return out;
}

// Validates a parsed JSON body. Returns the clean event.
function validateEvent(raw) {
  if (!isObj(raw)) throw new ApiError(400, 'MALFORMED_JSON');
  const ev = {};
  ev.session_id = check(raw, 'session_id', 'str');
  ev.seq = check(raw, 'seq', 'posint');
  if (raw.type === undefined || raw.type === null) throw missing();
  if (typeof raw.type !== 'string' || !TYPE_FIELDS[raw.type]) throw new ApiError(400, 'UNKNOWN_TYPE');
  ev.type = raw.type;
  ev.ts = check(raw, 'ts', 'ts');
  check(raw, 'received_at', 'ts'); // validated, never used
  for (const [f, k] of TYPE_FIELDS[ev.type]) {
    const cv = check(raw, f, k);
    if (cv !== undefined) ev[f] = cv;
  }
  ev.tsMs = parseTs(ev.ts);
  return ev;
}

// Stable JSON (sorted keys) for duplicate / payload-mismatch comparison.
function stable(v) {
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  if (isObj(v)) return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}';
  return JSON.stringify(v);
}

module.exports = { ApiError, validateEvent, stable, parseTs, MONEY_IN, MONEY_OUT };
