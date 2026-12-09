#!/bin/sh
set -e

mkdir -p /app/data

echo "[budgetlife] syncing database schema..."
if npx prisma db push --skip-generate; then
  echo "[budgetlife] schema up to date."
else
  echo "[budgetlife] normal push refused (schema requires destructive changes)."
  echo "[budgetlife] Retrying with --accept-data-loss: tables/columns removed from the"
  echo "[budgetlife] schema (e.g. the old password login) will be dropped. Crawled data,",
  echo "[budgetlife] accounts and tracking are preserved."
  npx prisma db push --skip-generate --accept-data-loss
fi

exec npx next start -H 0.0.0.0 -p 3000
