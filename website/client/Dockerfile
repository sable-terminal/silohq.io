# The website, as hosted (Cloud Run, europe-west2): built, then run as Next's self-contained server on $PORT.
# NEXT_PUBLIC_SITE_URL is read when it is built; /api/* is sent to the website server by the load balancer, and
# WEBSITE_API_ORIGIN is where this server passes it otherwise.
FROM node:24-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
ARG NEXT_PUBLIC_SITE_URL=https://silohq.io
ARG WEBSITE_API_ORIGIN=https://weapi.silohq.io
ENV NEXT_PUBLIC_SITE_URL=$NEXT_PUBLIC_SITE_URL WEBSITE_API_ORIGIN=$WEBSITE_API_ORIGIN
RUN npm run build

FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=8080 HOSTNAME=0.0.0.0
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build --chown=node:node /app/public ./public
USER node
EXPOSE 8080
CMD ["node", "server.js"]
