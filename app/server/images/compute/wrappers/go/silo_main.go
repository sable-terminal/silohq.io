// Silo's wrapper around a Go function (ENG-624). The person's file is package main and defines
// func Main(input any) (any, error); this file reads the input, calls it and writes the answer.
package main

import (
	"encoding/json"
	"io"
	"os"
)

func siloWrite(header map[string]any, value []byte) {
	h, _ := json.Marshal(header)
	os.Stdout.Write(h)
	if value != nil {
		os.Stdout.Write([]byte{0})
		os.Stdout.Write(value)
	}
}

func main() {
	data, err := io.ReadAll(os.Stdin)
	if err != nil {
		siloWrite(map[string]any{"error": "runtime", "message": "the input could not be read"}, nil)
		return
	}
	var input any
	_ = json.Unmarshal(data, &input)
	out, err := Main(input)
	if err != nil {
		siloWrite(map[string]any{"error": "runtime", "message": err.Error()}, nil)
		return
	}
	if out == nil {
		siloWrite(map[string]any{"error": "not_json", "message": "main returned nothing"}, nil)
		return
	}
	text, err := json.Marshal(out)
	if err != nil {
		siloWrite(map[string]any{"error": "not_json", "message": err.Error()}, nil)
		return
	}
	siloWrite(map[string]any{"value": nil}, text)
}
