# BudgetLife.eu — single-file on-prem deployment
# Build: docker build -t budgetlife .
# Run:   docker run -d -p 3000:3000 -v budgetlife-data:/app/data budgetlife
FROM node:22-alpine

WORKDIR /app
# some Lidl sites (e.g. .pl) send oversized response headers — default is 16 kB
# chromium powers the headless-browser page captures (ARCHIVE_BROWSER=1)
ENV NODE_ENV=production \
    DATABASE_URL=file:/app/data/budgetlife.db \
    NODE_OPTIONS=--max-http-header-size=1048576 \
    CHROMIUM_PATH=/usr/bin/chromium-browser

RUN apk add --no-cache chromium

COPY package.json package-lock.json ./
COPY prisma ./prisma
RUN npm ci --no-audit --no-fund

COPY . .
RUN npm run build && npm cache clean --force

COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh && addgroup -S budgetlife && adduser -S budgetlife -G budgetlife && mkdir -p /app/data && chown -R budgetlife:budgetlife /app
USER budgetlife

EXPOSE 3000
ENTRYPOINT ["docker-entrypoint.sh"]
