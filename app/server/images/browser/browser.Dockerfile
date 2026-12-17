# The browser runner's image (ENG-628): Node, Playwright's server (playwright-core, from package-lock.json only) and the
# Chromium headless shell that version of Playwright is built against, with the system libraries it needs. Nothing is
# fetched when it runs: the image is built once, pinned by its digest and mirrored, so it runs on an air-gapped cell as
# it does here. Build: npm run browser:image (from app/server).
FROM node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/silo/browsers
WORKDIR /opt/silo
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
 && node node_modules/playwright-core/cli.js install --with-deps --only-shell chromium \
 && rm -rf /var/lib/apt/lists/* /root/.npm /root/.cache /tmp/* \
 && npm uninstall -g npm corepack || true
COPY browserServer.mjs ./
# Chromium's profile, crash reports and caches go to /tmp, the pod's one writable place.
ENV HOME=/tmp XDG_CONFIG_HOME=/tmp XDG_CACHE_HOME=/tmp
USER 1000:1000
WORKDIR /tmp
EXPOSE 3000
ENTRYPOINT ["node", "/opt/silo/browserServer.mjs"]
