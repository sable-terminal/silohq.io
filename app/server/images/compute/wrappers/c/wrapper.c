/* Silo's wrapper around a C function (ENG-624): reads the input, calls the person's main (compiled as
   silo_user_main) and writes the answer. */
#include <stdio.h>
#include <stdlib.h>
#include "cJSON.h"

cJSON *silo_user_main(const cJSON *input);

static void header(const char *kind, const char *message) {
  cJSON *h = cJSON_CreateObject();
  cJSON_AddStringToObject(h, "error", kind);
  cJSON_AddStringToObject(h, "message", message);
  char *text = cJSON_PrintUnformatted(h);
  if (text) fputs(text, stdout);
  fflush(stdout);
}

void silo_fail(const char *message) {
  header("runtime", message ? message : "the code failed");
  exit(0);
}

int main(void) {
  size_t cap = 1 << 16, len = 0, n;
  char *buf = malloc(cap);
  if (!buf) { header("memory", "the input does not fit in memory"); return 0; }
  while ((n = fread(buf + len, 1, cap - len - 1, stdin)) > 0) {
    len += n;
    if (cap - len < 2) {
      char *grown = realloc(buf, cap * 2);
      if (!grown) { header("memory", "the input does not fit in memory"); return 0; }
      buf = grown;
      cap *= 2;
    }
  }
  buf[len] = 0;
  cJSON *input = cJSON_ParseWithLength(buf, len);
  free(buf);
  cJSON *out = silo_user_main(input);
  if (!out) { header("not_json", "main returned nothing"); return 0; }
  char *text = cJSON_PrintUnformatted(out);
  if (!text) { header("memory", "the answer does not fit in memory"); return 0; }
  fputs("{\"value\":null}", stdout);
  fputc(0, stdout);
  fputs(text, stdout);
  fflush(stdout);
  return 0;
}
