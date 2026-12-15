// ENG-624 fixture: ENG-620's forecast (Holt-Winters over generated series), as a Silo function.
package main

import (
	"errors"
	"math"
)

func holtWinters(y []float64, season int) float64 {
	alpha, beta, gamma := 0.3, 0.05, 0.2
	first, second := 0.0, 0.0
	for i := 0; i < season; i++ {
		first += y[i]
		second += y[season+i]
	}
	level := first / float64(season)
	trend := (second - first) / float64(season*season)
	seasonal := make([]float64, season)
	for i := range seasonal {
		seasonal[i] = y[i] - level
	}
	for t := range y {
		s := seasonal[t%season]
		prev := level
		level = alpha*(y[t]-s) + (1-alpha)*(level+trend)
		trend = beta*(level-prev) + (1-beta)*trend
		seasonal[t%season] = gamma*(y[t]-level) + (1-gamma)*s
	}
	sum := 0.0
	for h := 0; h < 28; h++ {
		sum += level + float64(h+1)*trend + seasonal[(len(y)+h)%season]
	}
	return sum
}

func Main(input any) (any, error) {
	m, ok := input.(map[string]any)
	if !ok {
		return nil, errors.New("the input is not an object")
	}
	n, length := int(m["series"].(float64)), int(m["length"].(float64))
	total := 0.0
	y := make([]float64, length)
	for k := 0; k < n; k++ {
		for t := 0; t < length; t++ {
			y[t] = 100 + 10*math.Sin(2*math.Pi*float64(t)/7) + 0.05*float64(t) + float64((t*7919+k*104729)%13)
		}
		total += holtWinters(y, 7)
	}
	return map[string]any{"series": n, "points": length, "checksum": math.Round(total*1e6) / 1e6}, nil
}
