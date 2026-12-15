# ENG-620 workload: Holt-Winters additive forecasting, standard library only, deterministic.
# main(input) -> {"series": n, "points": len, "checksum": float}; also runnable as a script.
import math, json, sys

def holt_winters(y, season, alpha=0.3, beta=0.05, gamma=0.2, horizon=28):
    level = sum(y[:season]) / season
    trend = (sum(y[season:2 * season]) - sum(y[:season])) / (season * season)
    seasonal = [y[i] - level for i in range(season)]
    for t in range(len(y)):
        s = seasonal[t % season]
        prev_level = level
        level = alpha * (y[t] - s) + (1 - alpha) * (level + trend)
        trend = beta * (level - prev_level) + (1 - beta) * trend
        seasonal[t % season] = gamma * (y[t] - level) + (1 - gamma) * s
    return [level + (h + 1) * trend + seasonal[(len(y) + h) % season] for h in range(horizon)]

def series(k, n):
    return [100 + 10 * math.sin(2 * math.pi * t / 7) + 0.05 * t + ((t * 7919 + k * 104729) % 13) for t in range(n)]

def main(inp):
    n_series, length = inp.get("series", 200), inp.get("length", 1825)
    total = 0.0
    for k in range(n_series):
        total += sum(holt_winters(series(k, length), 7))
    return {"series": n_series, "points": length, "checksum": round(total, 6)}

