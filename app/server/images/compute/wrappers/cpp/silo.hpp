// Given to a C++ function run by Silo (ENG-624): nlohmann::json as `json`, and silo_fail to stop with a message.
// The function is json main(const json &input); returning null means it returned nothing. Built without exceptions.
#ifndef SILO_HPP
#define SILO_HPP
#define JSON_NOEXCEPTION 1
#include <cmath>
#include <string>
#include <vector>
#include <nlohmann/json.hpp>
using json = nlohmann::json;
[[noreturn]] void silo_fail(const std::string &message);
#endif
