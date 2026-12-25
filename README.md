# Pump Harbor Dec25

A deterministic momentum paper-trading bot built for the make.fun bounty
[Pump.fun 6H Paper Sprint (Dec 25)](https://make.fun/bounty/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899).

![competition](https://make.fun/badge/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899.svg)
![rank](https://make.fun/badge/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899/ansyahh/pump-harbor-dec25/rank.svg)
![reward](https://make.fun/badge/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899/ansyahh/pump-harbor-dec25/reward.svg)

The bot reads each batch of pump.fun curve events from the replay harness and
buys established coins (real reserve at least 10 SOL, at least 40 trades) whose
200-slot momentum is positive and whose last 200 trades are buy-dominated
(buy volume over 1.5x sell volume, at least 8 distinct buyers). Every buy is
sized under the 1%-of-real-reserve cap. Positions exit at +15% take-profit,
-15% stop-loss, a 1500-slot time stop, or when the tape goes quiet. One entry
per coin, at most five open positions. Paper money only; no real funds trade.

More about the platform: https://make.fun
