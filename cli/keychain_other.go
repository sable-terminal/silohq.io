//go:build !darwin && !linux && !windows

package main

// platformStore: no credential store the CLI knows on this system, so sign-ins are kept in the file.
func platformStore(string) secretStore { return nil }
