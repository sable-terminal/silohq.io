# The container tier's toolchain image (ENG-624): compiles a Rust, C, C++ or Go function to a WASI module for Silo's
# WebAssembly runner. Everything a compile needs is in the image, fetched and checked when it is built and never at
# run time: Rust with its wasm32-wasip1 standard library and the crates in rust/Cargo.lock (serde, serde_json), built
# once; Debian's clang 19 with the WASI C library and libc++; cJSON (its release checked by hash) and nlohmann's json
# for C and C++; Go with its standard library prebuilt for wasip1. Pinned by digest and mirrored, it runs air-gapped.
# Build: npm run compute:images (from app/server).
FROM golang:1-bookworm@sha256:d4287285014a0f2664e06158c254c19ac707abbdc2120e66cf6a5b6b6d29ed8f AS go

FROM rust:1-slim-bookworm@sha256:e7e97f5b70b6b2ddad4aa07a235d2cf56863618ea254483aebf9e93fbac6f3bc
RUN apt-get update && apt-get install -y --no-install-recommends python3 clang-19 lld-19 wasi-libc libclang-rt-19-dev-wasm32 \
      libc++-19-dev-wasm32 libc++abi-19-dev-wasm32 nlohmann-json3-dev ca-certificates curl \
 && rm -rf /var/lib/apt/lists/* \
 && rustup target add wasm32-wasip1
COPY --from=go /usr/local/go /usr/local/go
ENV PATH=/usr/local/go/bin:$PATH

# Rust: the approved crates, built for wasm32-wasip1 (and serde's derive macro for this machine), kept as libraries.
# Cargo 1.100 keeps each crate's library under target/<triple>/release/build/<crate>/<hash>/out.
COPY rust/ /opt/silo/rust/project/
RUN cd /opt/silo/rust/project && CARGO_HOME=/tmp/cargo cargo build --release --locked --target wasm32-wasip1 \
 && mkdir -p /opt/silo/rust/deps /opt/silo/rust/host-deps \
 && find target/wasm32-wasip1/release -name '*.rlib' -path '*/out/*' -exec cp {} /opt/silo/rust/deps/ \; \
 && find target/release -name '*.so' -path '*/out/*' -exec cp {} /opt/silo/rust/host-deps/ \; \
 && for c in serde serde_json; do echo "$c=$(ls /opt/silo/rust/deps/lib${c}-*.rlib)"; done > /opt/silo/rust/externs.txt \
 && rm -rf target /tmp/cargo

# C and C++: cJSON compiled for wasm32-wasi; nlohmann's json header.
COPY wrappers/ /opt/silo/wrappers/
RUN mkdir -p /opt/silo/c/include /opt/silo/c/lib /opt/silo/cpp/include \
 && curl -fsSL -o /tmp/cjson.tar.gz https://github.com/DaveGamble/cJSON/archive/refs/tags/v1.7.19.tar.gz \
 && echo "7fa616e3046edfa7a28a32d5f9eacfd23f92900fe1f8ccd988c1662f30454562  /tmp/cjson.tar.gz" | sha256sum -c - \
 && tar -xzf /tmp/cjson.tar.gz -C /tmp \
 && cp /tmp/cJSON-1.7.19/cJSON.h /opt/silo/wrappers/c/silo.h /opt/silo/c/include/ \
 && clang-19 --target=wasm32-wasi -O2 -c /tmp/cJSON-1.7.19/cJSON.c -o /opt/silo/c/lib/cJSON.o \
 && cp -r /usr/include/nlohmann /opt/silo/cpp/include/ && cp /opt/silo/wrappers/cpp/silo.hpp /opt/silo/cpp/include/ \
 && rm -rf /tmp/cjson.tar.gz /tmp/cJSON-1.7.19 \
 && apt-get purge -y curl

# Go: the standard library prebuilt for wasip1, with the flags a compile uses, so a compile builds only the function.
RUN mkdir -p /tmp/warm && cp /opt/silo/wrappers/go/silo_main.go /tmp/warm/ \
 && printf 'package main\n\nimport (\n\t"fmt"\n\t"math"\n\t"sort"\n\t"strings"\n)\n\nfunc Main(input any) (any, error) {\n\t_ = math.Pi\n\t_ = sort.Ints\n\t_ = strings.ToUpper\n\treturn fmt.Sprint(input), nil\n}\n' > /tmp/warm/user.go \
 && printf 'module silo\n\ngo 1.21\n' > /tmp/warm/go.mod \
 && cd /tmp/warm && export GOOS=wasip1 GOARCH=wasm CGO_ENABLED=0 GOCACHE=/opt/silo/go/cache GOFLAGS=-mod=mod GOPROXY=off GOTOOLCHAIN=local \
 && go build -trimpath -ldflags='-s -w' -o /tmp/warm.wasm . && go build -trimpath std \
 && rm -rf /tmp/warm /tmp/warm.wasm

COPY computeRunner.py /opt/silo/computeRunner.py
RUN chmod -R a+rX /opt/silo /usr/local/rustup /usr/local/cargo /usr/local/go
ENV SILO_COMPUTE_KIND=toolchains
USER 1000:1000
WORKDIR /tmp
ENTRYPOINT ["python3", "-I", "/opt/silo/computeRunner.py"]
CMD ["--stdio"]
