# Washout Pacer — Hourly SOL/USDC Paper Trading

![make.fun](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-94dfa8ca.svg)
![rank](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-94dfa8ca/hioraeriska/solusdc21-pacer/rank.svg)
![reward](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-94dfa8ca/hioraeriska/solusdc21-pacer/reward.svg)

Deterministic hourly paper-trading bot for the
[Hourly SOL/USDC Paper Trading Challenge](https://make.fun/c/u-luna-dev-hourly-sol-usdc-paper-94dfa8ca)
on make.fun. It buys deep hourly washouts on the first green hour, trails
winners, cuts losers, halves size in drawdown, and paces small leader
probes so the minimum-trade guardrail is met in a quiet tape.
Long only, no leverage, paper money only.
