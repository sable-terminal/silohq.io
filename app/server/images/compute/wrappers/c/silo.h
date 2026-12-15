/* Given to a C function run by Silo (ENG-624): cJSON for the input and the answer, and silo_fail to stop with a
   message. The function is cJSON *main(const cJSON *input); returning NULL means it returned nothing. */
#ifndef SILO_H
#define SILO_H
#include <math.h>
#include <stdlib.h>
#include <string.h>
#include "cJSON.h"
void silo_fail(const char *message);
#endif
