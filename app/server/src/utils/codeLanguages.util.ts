// The languages sandboxed code is written in (D323; ENG-624), what each has to hand, and the first lines a person
// starts from: one list for the contracts, the sandbox, the AI FDE's instructions and the web's editors. Pure, with
// no Node import, so the web reads it as it is. tests/utils/codeLanguages.test.ts runs every starter.

export const CODE_LANGUAGES = ['typescript', 'python', 'rust', 'c', 'cpp', 'go'] as const;
export type CodeLanguage = (typeof CODE_LANGUAGES)[number];

/** Compiled to WebAssembly by the container tier's toolchains, then run in the sandbox runner. */
export const COMPILED_LANGUAGES = ['rust', 'c', 'cpp', 'go'] as const;
export type CompiledLanguage = (typeof COMPILED_LANGUAGES)[number];

/** The approved libraries (images/compute/requirements.in): Python importing any of them runs in the container tier. */
export const COMPUTE_LIBRARIES = ['numpy', 'scipy', 'pandas', 'sklearn', 'statsmodels', 'ortools', 'highspy', 'networkx', 'simpy'] as const;

export const LANGUAGE_NAMES: Record<CodeLanguage, string> = { typescript: 'TypeScript', python: 'Python', rust: 'Rust', c: 'C', cpp: 'C++', go: 'Go' };

/** The function each language's code defines: Go's is exported, so Main. */
export const ENTRY_NAMES: Record<CodeLanguage, string> = { typescript: 'main', python: 'main', rust: 'main', c: 'main', cpp: 'main', go: 'Main' };

/** What each language has to hand and how it is run, in a sentence for an editor's hint and the AI FDE. */
export const LANGUAGE_HINTS: Record<CodeLanguage, string> = {
  typescript: 'TypeScript: types are removed, not checked; enums and namespaces are not allowed.',
  python: 'Python 3.12 with its standard library; numpy, SciPy, pandas, scikit-learn, statsmodels, OR-Tools, HiGHS, NetworkX and SimPy too, where this Silo has its container tier.',
  rust: 'Rust 2021, compiled to WebAssembly: fn main(input: Value) returns a Value or a Result of one; serde_json\'s Value and json! are in scope, serde too.',
  c: 'C (gnu17), compiled to WebAssembly: cJSON *main(const cJSON *input); cJSON is included, and silo_fail("why") stops with a message.',
  cpp: 'C++20 without exceptions, compiled to WebAssembly: json main(const json &input), json being nlohmann\'s; silo_fail("why") stops with a message.',
  go: 'Go, compiled to WebAssembly: package main with func Main(input any) (any, error); the standard library.',
};

/** Whether Python code imports an approved library, and so runs in the container tier. */
const LIBRARY_IMPORT = new RegExp(`^[ \\t]*(?:from[ \\t]+(?:${COMPUTE_LIBRARIES.join('|')})\\b|import[ \\t]+(?:[\\w.]+(?:[ \\t]+as[ \\t]+\\w+)?[ \\t]*,[ \\t]*)*(?:${COMPUTE_LIBRARIES.join('|')})\\b)`, 'm');

export function usesLibraries(source: string): boolean {
  return LIBRARY_IMPORT.test(source);
}

/** A pipeline's code step (main(rows)): given the step's rows, each its column values by name; returns the rows that go on. */
export const STEP_STARTERS: Record<CodeLanguage, string> = {
  python: 'def main(rows):\n    # rows: a list of dicts, each a row\'s column values\n    return rows\n',
  typescript: 'function main(rows: Record<string, unknown>[]) {\n  // rows: each a row\'s column values\n  return rows;\n}\n',
  rust: '// rows: an array of objects, each a row\'s column values\nfn main(rows: Value) -> Value {\n    rows\n}\n',
  c: '/* rows: an array of objects, each a row\'s column values */\ncJSON *main(const cJSON *rows) {\n  return cJSON_Duplicate(rows, 1);\n}\n',
  cpp: '// rows: an array of objects, each a row\'s column values\njson main(const json &rows) {\n  return rows;\n}\n',
  go: 'package main\n\n// rows: a []any of map[string]any, each a row\'s column values\nfunc Main(rows any) (any, error) {\n\treturn rows, nil\n}\n',
};

/** A code function (D392, main(items)): one value for each item, { object: the properties it reads, params: what an Action gives it }. */
export const FUNCTION_STARTERS: Record<CodeLanguage, string> = {
  typescript: '// items: one for each object, { object: the properties it reads, by name, params: what an Action gives it }\nfunction main(items) {\n  return items.map((item) => item.object.amount * 2);\n}\n',
  python: '# items: one for each object, {"object": the properties it reads, by name, "params": what an Action gives it}\ndef main(items):\n    return [item["object"]["amount"] * 2 for item in items]\n',
  rust: '// items: one for each object, {"object": the properties it reads, by name, "params": what an Action gives it}\nfn main(items: Value) -> Value {\n'
    + '    let items = items.as_array().cloned().unwrap_or_default();\n'
    + '    json!(items.iter().map(|item| item["object"]["amount"].as_f64().unwrap_or(0.0) * 2.0).collect::<Vec<f64>>())\n}\n',
  c: '/* items: one for each object, {"object": the properties it reads, by name, "params": what an Action gives it} */\ncJSON *main(const cJSON *items) {\n'
    + '  cJSON *out = cJSON_CreateArray();\n  const cJSON *item;\n  cJSON_ArrayForEach(item, items) {\n'
    + '    const cJSON *object = cJSON_GetObjectItem(item, "object");\n'
    + '    cJSON_AddItemToArray(out, cJSON_CreateNumber(cJSON_GetNumberValue(cJSON_GetObjectItem(object, "amount")) * 2));\n  }\n  return out;\n}\n',
  cpp: '// items: one for each object, {"object": the properties it reads, by name, "params": what an Action gives it}\njson main(const json &items) {\n'
    + '  json out = json::array();\n  for (const auto &item : items) out.push_back(item.value("object", json::object()).value("amount", 0.0) * 2);\n  return out;\n}\n',
  go: 'package main\n\n// items: one for each object, {"object": the properties it reads, by name, "params": what an Action gives it}\nfunc Main(items any) (any, error) {\n'
    + '\tout := []float64{}\n\tlist, _ := items.([]any)\n\tfor _, item := range list {\n\t\tobject, _ := item.(map[string]any)["object"].(map[string]any)\n'
    + '\t\tamount, _ := object["amount"].(float64)\n\t\tout = append(out, amount*2)\n\t}\n\treturn out, nil\n}\n',
};

/**
 * A code block of the registry (ENG-622, main(input)): given each of its inputs by name (a table as a list of row objects)
 * and params (the settings it is run with); returns each of its outputs by name. These starters take a table and give it on.
 */
export const BLOCK_STARTERS: Record<CodeLanguage, string> = {
  python: '# input: each input by name (a table is a list of dicts), and "params": the settings it is run with\ndef main(input):\n    return {"table": input["table"]}\n',
  typescript: '// input: each input by name (a table is a list of row objects), and params: the settings it is run with\n'
    + 'function main(input: { table: Record<string, unknown>[]; params: Record<string, unknown> }) {\n  return { table: input.table };\n}\n',
  rust: '// input: each input by name (a table is an array of row objects), and "params": the settings it is run with\nfn main(input: Value) -> Value {\n'
    + '    json!({ "table": input["table"].clone() })\n}\n',
  c: '/* input: each input by name (a table is an array of row objects), and "params": the settings it is run with */\ncJSON *main(const cJSON *input) {\n'
    + '  cJSON *out = cJSON_CreateObject();\n  cJSON_AddItemToObject(out, "table", cJSON_Duplicate(cJSON_GetObjectItem(input, "table"), 1));\n  return out;\n}\n',
  cpp: '// input: each input by name (a table is an array of row objects), and "params": the settings it is run with\njson main(const json &input) {\n'
    + '  return json{{"table", input.value("table", json::array())}};\n}\n',
  go: 'package main\n\n// input: each input by name (a table is a []any of map[string]any), and "params": the settings it is run with\nfunc Main(input any) (any, error) {\n'
    + '\tin, _ := input.(map[string]any)\n\treturn map[string]any{"table": in["table"]}, nil\n}\n',
};
