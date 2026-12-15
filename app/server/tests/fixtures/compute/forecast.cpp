// ENG-624 fixture: ENG-620's forecast (Holt-Winters over generated series), as a Silo function.
static double holt_winters(const std::vector<double> &y, std::size_t season) {
  double first = 0, second = 0;
  for (std::size_t i = 0; i < season; i++) { first += y[i]; second += y[season + i]; }
  double level = first / season, trend = (second - first) / double(season * season);
  std::vector<double> seasonal(season);
  for (std::size_t i = 0; i < season; i++) seasonal[i] = y[i] - level;
  for (std::size_t t = 0; t < y.size(); t++) {
    double s = seasonal[t % season], prev = level;
    level = 0.3 * (y[t] - s) + 0.7 * (level + trend);
    trend = 0.05 * (level - prev) + 0.95 * trend;
    seasonal[t % season] = 0.2 * (y[t] - level) + 0.8 * s;
  }
  double sum = 0;
  for (std::size_t h = 0; h < 28; h++) sum += level + (h + 1.0) * trend + seasonal[(y.size() + h) % season];
  return sum;
}

json main(const json &input) {
  std::size_t series = input.value("series", 0), length = input.value("length", 0);
  if (series == 0 || length < 14) silo_fail("series and length are needed");
  double total = 0;
  std::vector<double> y(length);
  for (std::size_t k = 0; k < series; k++) {
    for (std::size_t t = 0; t < length; t++)
      y[t] = 100.0 + 10.0 * std::sin(2.0 * M_PI * double(t) / 7.0) + 0.05 * double(t) + double((t * 7919 + k * 104729) % 13);
    total += holt_winters(y, 7);
  }
  return {{"series", series}, {"points", length}, {"checksum", std::round(total * 1e6) / 1e6}};
}
