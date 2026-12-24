# The Rust SDK's test image (ENG-737, D-39 a): Rust with the crates the Rust SDK this Silo generates depends on (reqwest's
# blocking client over rustls, serde, serde_json), fetched by rust/scenario/Cargo.lock and built once when the image is
# built, never at test time, so tests/services/sdks.test.ts builds the SDK a customer downloads with its default features
# and runs the shared scenario natively, offline. socat lends the container the host's addresses (the test cell and its
# stand-in), and curl plays the person's browser at the scenario's own loopback. Kept apart from the compute toolchain
# image, which compiles customer code. Pinned by digest; mirror it for air-gapped cells.
# Build: npm run sdk:images (from app/server).
FROM rust:1-slim-bookworm@sha256:e7e97f5b70b6b2ddad4aa07a235d2cf56863618ea254483aebf9e93fbac6f3bc
RUN apt-get update && apt-get install -y --no-install-recommends socat curl ca-certificates \
 && rm -rf /var/lib/apt/lists/*

# The SDK's dependencies, built for this machine (the dev profile, which a test compiles fastest) against a stand-in for
# the SDK at /sdk, where the test puts the real one.
COPY rust/ /opt/silo/sdk-rust/
RUN mkdir -p /sdk && cp -r /opt/silo/sdk-rust/sdk-stub/. /sdk/ \
 && cd /opt/silo/sdk-rust/scenario && CARGO_HOME=/opt/silo/cargo cargo build --locked \
 && rm -rf /sdk/* /opt/silo/sdk-rust/scenario/target/debug/scenario \
 && chmod -R a+rwX /opt/silo /sdk
ENV CARGO_HOME=/opt/silo/cargo CARGO_NET_OFFLINE=true
WORKDIR /opt/silo/sdk-rust/scenario
