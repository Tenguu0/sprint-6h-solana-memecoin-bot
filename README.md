# Sprint — 6-Hour Solana Memecoin Paper-Trading Bot

[![competition](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)
[![rank](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/Tenguu0/sprint-6h-solana-memecoin-bot/rank.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)
[![reward](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/Tenguu0/sprint-6h-solana-memecoin-bot/reward.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)

Entry for the [make.fun bounty "$2 Sprint: 6-Hour Solana Memecoin Paper-Trading Bot"](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7) — build a bot that trades 10 SOL of paper money on a 6-hour replay of Solana memecoin (pump.fun) data; the best net PnL above holding cash wins $2. See the [leaderboard](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7).

## Strategy

A selective launch sniper. It watches every pump.fun launch from its `CreateEvent` and buys only the narrow slice whose opening tape looks like a real crowd rather than the creator's own cluster:

- buy only in the **first 45 slots** after creation;
- the curve holds **0.3–30 SOL** of real SOL;
- the creator bought **at most 1 SOL** in the create slot;
- **exactly two** distinct non-creator wallets have bought so far;
- the creator has **not sold**.

It buys **0.10 SOL** (capped at 1% of the curve's real SOL, never less than 0.005 SOL) in a single order, then exits the whole position at **+30%**, at **−20%**, after **60 slots**, or the moment the creator sells — also a single order. One order per buy, one per sell: splitting an order only burns an extra tx fee per piece and buys nothing.

## Why this shape

Swept on the kit's dev window (24h of pump.fun data, 1,222 coins). The shipped pilots all lose on dev: momentum −9.49 SOL, reversion −4.07 SOL, the stock sniper −0.46 SOL. The opening price pops a median +17% in the first 5 slots and then decays, so a bot that buys after the pop is priced in loses the fee drag on almost every coin. The tight filter above is the one that flipped the sign. The 28-of-35 "completions" in the dev window all happen in the create slot itself (a coordinated cluster buys ~85 SOL at once), so no replay bot can ever catch the 14.7x graduation payoff — this bot does not chase it.

## Dev grade (official `grade-local`, `--driver process`)

| | |
|---|---|
| Net PnL | **+0.1327 SOL** (beats hold-cash 0) |
| Net PnL at 2x fees | +0.0255 SOL |
| Fills | 232 |
| Distinct mints | 116 |
| Counted round trips (≥ 0.01 SOL) | 90 |
| Max drawdown | 0.016 |
| Win rate | 24.1% |
| Valid / deterministic | yes — L1 reproduced |
| Constraints | fills ✓, mints ✓, drawdown ✓, compliant ✓ |

For comparison, the same filter implemented with the kit pilot's order-splitting grades +0.070 SOL — the single-order discipline is worth ~0.04 SOL in saved tx fees.

## Run

```sh
node main.ts
```

`main.ts` is the entrypoint (Node 22, stdlib only, deterministic — no clock, no randomness, no network, no model calls). `vendor/makefun-bot.ts` is the kit's protocol shim, copied byte-identical from the competition kit (`sdk/ts/makefun-bot.ts`).

## License

MIT — see [LICENSE](LICENSE).
