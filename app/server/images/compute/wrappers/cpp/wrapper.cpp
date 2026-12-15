// Silo's wrapper around a C++ function (ENG-624): reads the input, calls the person's main (compiled as
// silo_user_main) and writes the answer.
#include <cstdio>
#include <cstdlib>
#include "silo.hpp"

json silo_user_main(const json &input);

static void header(const char *kind, const std::string &message) {
  json h = {{"error", kind}, {"message", message}};
  std::string text = h.dump(-1, ' ', false, json::error_handler_t::replace);
  std::fwrite(text.data(), 1, text.size(), stdout);
  std::fflush(stdout);
}

void silo_fail(const std::string &message) {
  header("runtime", message);
  std::exit(0);
}

int main() {
  std::string text;
  char buf[65536];
  size_t n;
  while ((n = std::fread(buf, 1, sizeof buf, stdin)) > 0) text.append(buf, n);
  json input = json::parse(text, nullptr, false);
  json out = silo_user_main(input);
  if (out.is_null()) { header("not_json", "main returned nothing"); return 0; }
  std::string answer = out.dump(-1, ' ', false, json::error_handler_t::replace);
  std::fputs("{\"value\":null}", stdout);
  std::fputc(0, stdout);
  std::fwrite(answer.data(), 1, answer.size(), stdout);
  std::fflush(stdout);
  return 0;
}
