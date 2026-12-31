# Silo's server image (GC1, ENG-752): every Node service of the catalogue in one image, the process chosen at run time by
# SILO_SERVICE (and SILO_SERVICES, where several share a process), as `npm run try` runs them. The gateway serves the
# web client's static export from inside it (D138, GATEWAY_WEB_ROOT), the admin portal the staff console's (ENG-745,
# ADMIN_PORTAL_WEB_ROOT). The image carries a CycloneDX SBOM of its npm dependencies, the server's and the web
# client's (spec 11.1: fleet-control refuses a release without them), at /opt/silo/sbom.
#
# Build from app/ (the web client imports the server's contracts): npm run image:server (from app/server).
# Pushing it to Artifact Registry waits for the cell's spending approval (GC8); until then it is built here and in CI.

# The base, pinned by digest so the image is the same wherever it is built (air-gapped cells mirror it).
ARG NODE_IMAGE=node:25-bookworm-slim@sha256:81db02c4b671288a03915da9534dbd54f96d0e7c24d80ccc54f5b36b2e684370

# The tools that compile native dependencies (pkcs11js, the HSM's): in the stages that install, never in the image.
FROM ${NODE_IMAGE} AS builder
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*

# The server's dependencies as it runs (no development tools), and their SBOM.
FROM builder AS server-deps
WORKDIR /app/server
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund \
 && npm sbom --omit=dev --package-lock-only --sbom-format=cyclonedx --sbom-type=application > /sbom.server.cdx.json

# The web client's and the staff console's static exports, built with the server's sources beside them, as they import
# its contracts.
FROM builder AS web
WORKDIR /app
COPY server/package.json server/package-lock.json server/
RUN cd server && npm ci --no-audit --no-fund
COPY web/package.json web/package-lock.json web/
RUN cd web && npm ci --no-audit --no-fund \
 && npm sbom --omit=dev --package-lock-only --sbom-format=cyclonedx --sbom-type=application > /sbom.web.cdx.json
COPY server/ server/
COPY web/ web/
RUN cd web && NEXT_TELEMETRY_DISABLED=1 npx next build && NEXT_TELEMETRY_DISABLED=1 npx next build staff

# The image: the server's sources run as TypeScript by Node, its production dependencies, the exports, the SBOMs.
FROM ${NODE_IMAGE}
ENV NODE_ENV=production GATEWAY_WEB_ROOT=/opt/silo/web ADMIN_PORTAL_WEB_ROOT=/opt/silo/staff
WORKDIR /opt/silo/server
COPY --from=server-deps /app/server/node_modules ./node_modules
COPY server/package.json server/server.ts server/sandboxRunner.ts server/tsconfig.json ./
COPY server/src ./src
COPY --from=web /app/web/out /opt/silo/web
COPY --from=web /app/web/staff/out /opt/silo/staff
COPY --from=server-deps /sbom.server.cdx.json /opt/silo/sbom/server.cdx.json
COPY --from=web /sbom.web.cdx.json /opt/silo/sbom/web.cdx.json
USER node
ENTRYPOINT ["node", "server.ts"]
