# Pump.fun 6H Paper Sprint (Dec 17) bot

[![make.fun competition](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/shieui/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/shieui/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)

A deterministic paper-trading bot for the make.fun competition
[Pump.fun 6H Paper Sprint (Dec 17)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123),
scored by net PnL on a 6-hour pump.fun replay. Paper money only; no real
funds are traded.

## How it trades

- **Entries:** young coins (created within 1,000 slots) holding 8–35 SOL
  of real reserves, with buy-dominated trailing-300-slot flow — at least
  12 buys from at least 8 unique buyers, at least 92% of volume on the buy
  side, momentum between 0% and +35% — whose creator has not sold.
- **Sizing:** one tranche per coin, at most 0.35 SOL and at most 90% of
  the per-batch buy cap (1% of real reserves).
- **Exits:** half sold at +25%, a hard stop at −7% versus cost, a trailing
  stop armed at +15% with a 7-point giveback, a 700-slot time stop, and
  an immediate exit if the creator sells.
- **Guardrails:** new entries stop if marked equity falls below 6.5 SOL
  (protecting the 50% max-drawdown bar); late in the run, small 0.015 SOL
  trades on looser flow evidence fill the 20-coin round-trip quota if it
  is still short.

## Run

```sh
node main.ts
```

Speaks `agent-fun/replay/v2` on stdin/stdout: a `hello` line, then one
reply of orders per `batch`. Node 22.18+ runs the TypeScript as-is; the
only dependency is the vendored kit shim in `vendor/makefun-bot.ts`
(byte-identical copy of the kit SDK). Deterministic: no clock, no
randomness, no network, no environment reads.

See [STRATEGY.md](STRATEGY.md) for the reasoning.
