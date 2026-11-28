// The few WebAssembly calls the sandbox makes (D323), typed here because the server's libraries
// (ES2023 and Node's types) carry no WebAssembly declarations.

/** A compiled module: opaque, posted to a worker thread as it is. */
export type WasmModule = object & { readonly kind?: 'WebAssembly.Module' };
export interface WasmMemory { readonly buffer: ArrayBuffer }
export interface WasmInstance { readonly exports: { memory: WasmMemory; _start: () => unknown } & Record<string, unknown> }

interface WasmApi {
  compile(bytes: Uint8Array): Promise<WasmModule>;
  instantiate(module: WasmModule, imports: Record<string, Record<string, unknown>>): Promise<WasmInstance>;
  RuntimeError: new (message?: string) => Error;
}

export const wasm: WasmApi = (globalThis as unknown as { WebAssembly: WasmApi }).WebAssembly;
