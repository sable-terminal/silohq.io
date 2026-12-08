# The website server, as hosted (Cloud Run, europe-west2): Node runs its TypeScript directly. Enquiries are kept in
# Postgres (ENQUIRIES_DATABASE_URL); a container's own disk does not survive a restart or a redeploy.
FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production HTTP_HOST=0.0.0.0 HTTP_PORT=8080
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY tsconfig.json server.ts ./
COPY src ./src
# Run without ENQUIRIES_DATABASE_URL (to try it), it keeps them in SQLite here, gone with the container.
RUN mkdir -p /app/data && chown node:node /app/data
USER node
EXPOSE 8080
CMD ["node", "--disable-warning=ExperimentalWarning", "server.ts"]
