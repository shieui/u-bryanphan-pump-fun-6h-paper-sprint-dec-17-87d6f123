# Strategy notes

Flow-following, not creation-sniping. A fresh bonding curve holds no real
SOL, so the 1%-of-real-reserve order cap makes the earliest buys dust;
and most new coins die within minutes. Waiting for 8+ SOL of real
reserves plus a crowd of distinct buyers means the cap permits a
meaningful tranche and other traders have already paid to discover
whether the coin has a pulse. The trade-off is missing the first
vertical leg in exchange for not funding the graveyard.

The filters each remove a known failure mode:

- **Age cap (1,500 slots):** old coins that suddenly move are usually
  being farmed; young coins are where the 6-hour window's PnL lives.
- **Reserve band (8–35 SOL):** below 8 SOL the order cap strangles size
  and slippage eats the edge; above 35 SOL the easy multiple is gone and
  a 0.35 SOL tranche is a rounding error against the curve.
- **Buy share ≥ 92% with ≥ 8 unique buyers:** one wallet wash-trading
  itself produces volume without a crowd; distinct buyers are the
  cheapest sybil resistance available in the event stream.
- **Momentum band (0% to +35%):** following a rise is the strategy;
  arriving after the vertical is exit liquidity for whoever caused it.
- **Creator-has-not-sold:** the creator selling into the first pump is
  the single clearest rug precursor in the data; it both blocks entry
  and forces an immediate exit if it happens while holding.

Exits are mechanical because the replay gives two slots of latency and
no second chances to deliberate: bank half at +25%, cut at −7%, trail
from +15% with a 7-point giveback, leave after 700 slots of nothing.
Sell slippage is left wide open — an exit that does not fill is worse
than an exit at a poor price — while buys carry a 15% slippage guard so
a coin that gaps during latency is skipped rather than chased.

Guardrails: five 0.35 SOL tranches put ~17% of the 10 SOL capital at
risk, and halting new entries below 6.5 SOL of marked equity keeps the
50% max-drawdown bar comfortably out of reach. The 20-coin round-trip
quota is handled late and cheaply (0.015 SOL, looser flow) only if the
main strategy has not already banked it, because qualifying trades that
lose a little beat a profitable book that ranks below every qualifier.

Everything is deterministic: candidate ordering is by buy share, unique
buyers, then mint address; there is no clock, randomness, network, or
environment access anywhere in `main.ts`.

Dev-window tuning: a first looser parameter set (7 buys, 82% share,
0.30 SOL) graded at −2.02 SOL over 650 fills — fees ate the book.
Tightening entry evidence in two steps brought the dev grade to
−0.087 SOL over 83 fills / 27 coins, guardrails met, max drawdown
1.6%. The dev window is one small sample, not a forecast.
