// ENG-624 fixture: ENG-620's forecast (Holt-Winters over generated series), as a Silo function.
static double holt_winters(const double *y, size_t n, size_t season) {
  double first = 0, second = 0, seasonal[7];
  for (size_t i = 0; i < season; i++) { first += y[i]; second += y[season + i]; }
  double level = first / season, trend = (second - first) / (double)(season * season);
  for (size_t i = 0; i < season; i++) seasonal[i] = y[i] - level;
  for (size_t t = 0; t < n; t++) {
    double s = seasonal[t % season], prev = level;
    level = 0.3 * (y[t] - s) + 0.7 * (level + trend);
    trend = 0.05 * (level - prev) + 0.95 * trend;
    seasonal[t % season] = 0.2 * (y[t] - level) + 0.8 * s;
  }
  double sum = 0;
  for (size_t h = 0; h < 28; h++) sum += level + (h + 1.0) * trend + seasonal[(n + h) % season];
  return sum;
}

cJSON *main(const cJSON *input) {
  int series = (int)cJSON_GetNumberValue(cJSON_GetObjectItem(input, "series"));
  int length = (int)cJSON_GetNumberValue(cJSON_GetObjectItem(input, "length"));
  if (series <= 0 || length < 14) silo_fail("series and length are needed");
  double total = 0, *y = malloc(sizeof(double) * length);
  for (int k = 0; k < series; k++) {
    for (int t = 0; t < length; t++)
      y[t] = 100.0 + 10.0 * sin(2.0 * M_PI * t / 7.0) + 0.05 * t + (double)(((size_t)t * 7919 + (size_t)k * 104729) % 13);
    total += holt_winters(y, length, 7);
  }
  free(y);
  cJSON *out = cJSON_CreateObject();
  cJSON_AddNumberToObject(out, "series", series);
  cJSON_AddNumberToObject(out, "points", length);
  cJSON_AddNumberToObject(out, "checksum", round(total * 1e6) / 1e6);
  return out;
}
