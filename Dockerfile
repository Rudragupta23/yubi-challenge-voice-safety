# Production container for the Voice Agent Safety Auditor (Problem 4).
# Pinned base image (exact Node patch + Alpine release) and pinned npm lockfile => reproducible build.
FROM node:22.23.4-alpine3.23

ENV NODE_ENV=production \
    NPM_CONFIG_UPDATE_NOTIFIER=false \
    NPM_CONFIG_FUND=false \
    NPM_CONFIG_AUDIT=false \
    TZ=UTC

WORKDIR /app

# 1) dependencies first (layer cache); `npm ci` fails if package-lock.json and package.json disagree
COPY package.json package-lock.json .npmrc ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

# 2) application code, policy, tests, held-out fixtures
COPY config ./config
COPY src ./src
COPY scripts ./scripts
COPY tests ./tests

RUN mkdir -p /app/reports /app/data && chown -R node:node /app/reports /app/data
USER node
EXPOSE 8080

# Default = one-command evaluation: full test suite, then the 100k-call end-to-end run
# (generate -> audit -> verify invariants -> evaluate). Exits non-zero on any failure.
# Dashboard instead: docker run --rm -p 8080:8080 <image> sh -c "node scripts/e2e.js && node src/server/index.js"
CMD ["sh", "-c", "node --test 'tests/**/*.test.js' && node scripts/e2e.js"]
