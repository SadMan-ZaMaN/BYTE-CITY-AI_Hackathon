# Night Watch: real-time fraud rule engine

Byte City AI Hackathon (RUET CSE Fest 2K27), Mission 01. An HTTP service that receives a bank's event stream, keeps each simulated night's state, turns the risk desk's spoken English rules into exact rules, and returns a decision for every event.

- `GET /health` returns `{"status":"ok"}`
- `POST /decide` accepts one event and returns one decision (Problem Statement §7–§8)

## Tech stack

- Node.js 20+ with only the built-in `http` module. There are no npm dependencies.
- In-memory state per `session_id`.
- Google Gemini API (free tier) translates the English rule texts into the rule language. Free-tier limits are per model (per minute and per day) and per project, so the service rotates across a pool of Gemini models (`gemini-3.5-flash`, `gemini-3-flash-preview`, `gemini-3.5-flash-lite`, ...) and across several API keys (`GEMINI_API_KEYS`), skipping any model or key that is rate-limited or overloaded until its cooldown ends.
- Hosted on Render (free web service).

## How it works

| File | What it does |
| ---- | ------------ |
| `src/server.js` | HTTP routing. Per session it handles duplicates (replays the stored answer), `PAYLOAD_MISMATCH`, `STALE_SEQ`, strict `seq` ordering and the gap timeout (`gap_timeout_ms`). |
| `src/validate.js` | Request validation (`MALFORMED_JSON`, `MISSING_FIELD`, `INVALID_FIELD`, `UNKNOWN_TYPE`). Builds a clean event that holds only the fields the spec defines, so unknown fields are ignored. |
| `src/engine.js` | Bank mechanics and the decision pipeline: money in, frozen, funds, rules, hold capacity, freeze, apply. Also holds and analyst verdicts. |
| `src/rules.js` | Condition evaluation (`all`/`any`/`not`, strict types, missing facts). The final decision is the most severe matched rule (DECLINE > HOLD > APPROVE). Reason codes come only from the matched rules whose decision won, in evaluation order (organisers' clarification). |
| `src/facts.js` | Built-in facts and every feature in the keyword table, computed from the night's history with sliding windows. |
| `src/compiler.js`, `src/prompt.js` | Compiles rule texts with Gemini. Results are cached by text, and Gemini output is validated. Decision, reason, freeze and stop are also read straight from the fixed outcome words of the text (Rule Language §1.7). A ruleset event is always answered with the ACK within the time limit. If Gemini is slow, compiling continues in the background and the previous ruleset stays in force until the new one is ready; money events wait for it up to their own deadline. |

## Run locally

```bash
cp .env.example .env        # put your GEMINI_API_KEY in .env
npm run dev                 # http://localhost:3000
```

Production: `npm start` (reads `PORT` and `GEMINI_API_KEY` from the environment).

## Tests

```bash
# Night 0 replay without calling Gemini (pre-translated fixtures):
COMPILE_FIXTURES=test/fixtures-night0.json npm start
node test/replay.js path/to/Night_Watch_Night_0.json

# Edge cases (validation, duplicates, holds, verdicts, freeze, gap timeout, out-of-order):
COMPILE_FIXTURES=test/fixtures-edge.json npm start
node test/edge.js

# More edge cases (INTERNAL transfers with LEGIT/FRAUD verdicts, confirmed-fraud payees, hold capacity
# per Dhaka hour, multi-rule matches, duplicates after RULES_UPDATE, several gaps at once, isolation):
COMPILE_FIXTURES=test/fixtures-edge2.json npm start
node test/edge2.js

# Rush hour: 30 concurrent withdrawals on one account, sent in random order:
node test/rush.js

# Gemini translation accuracy and speed:
npm run llm-check
```

## AI tools used

- **Claude Code (Anthropic, Claude Opus 5.5):** coding assistant. Helped read the spec, design the architecture and write the code and tests during the contest window.
- **Google Gemini API (gemini-3.5-flash, gemini-3-flash-preview, gemini-3.5-flash-lite and other Flash models, free tier):** used at runtime to translate the risk desk's English rules into the rule language.
- **ChatGPT (OpenAI):** general preparation before the contest (no code).

All code was written during the contest (10 Dec 2026, 6–10 PM) and the team can explain it.

## Team

- Team: Dekha Jabe
- Members: Sk. Arib Rajin Shahan, Fatin Nehal Zubaeer, Sadman Zaman, Irfan Sadiq
