// Offline security checks for the pure validators in src/lib/net.ts and
// src/lib/ratelimit.ts. Run: npx tsc src/lib/net.ts src/lib/ratelimit.ts \
//   --outDir /tmp/budgetlife-sec --module commonjs --target es2022 --skipLibCheck \
//   --esModuleInterop --moduleResolution node && node scripts/security-check.mjs
import assert from "node:assert";
import * as net from "/tmp/budgetlife-sec/net.js";
import * as rl from "/tmp/budgetlife-sec/ratelimit.js";

const SUFFIXES = net.IMAGE_HOST_SUFFIXES;

// --- host allowlist -------------------------------------------------------
for (const h of ["www.lidl.de", "lidl.pt", "lidl.com.mt", "lidl.co.uk", "manuals.sit-connect.com"]) {
  assert.ok(net.hostAllowed(h, SUFFIXES), `should allow ${h}`);
}
for (const h of [
  "lidl.evil.com",       // look-alike that the old regex accepted
  "lidl.evil.example",
  "evillidl.de",
  "notlidl.de",
  "schwarz.evil.com",
  "lidl.de.evil.com",
  "evil.com",
  "localhost",
  "metadata.google.internal",
]) {
  assert.ok(!net.hostAllowed(h, SUFFIXES), `should reject ${h}`);
}

// --- private/internal IP ranges ------------------------------------------
for (const ip of [
  "127.0.0.1", "10.0.0.5", "172.16.0.1", "172.31.255.255", "192.168.1.1",
  "169.254.169.254", "0.0.0.0", "100.64.0.1", "::1", "fe80::1", "fd00::1",
  "::ffff:127.0.0.1",
]) {
  assert.ok(net.isPrivateIp(ip), `should flag private ${ip}`);
}
for (const ip of ["8.8.8.8", "1.1.1.1", "2606:4700::1111", "172.32.0.1", "172.15.255.255"]) {
  assert.ok(!net.isPrivateIp(ip), `should allow public ${ip}`);
}
assert.ok(net.isPrivateIp("not-an-ip"), "unparseable IP must be flagged");

// --- rate limiter ---------------------------------------------------------
const key = `test:${Math.random()}`;
for (let i = 0; i < 5; i++) assert.ok(rl.hit(key, 5, 60_000).ok, "calls 1-5 pass");
const blocked = rl.hit(key, 5, 60_000);
assert.ok(!blocked.ok, "6th call is limited");
assert.ok(blocked.retryAfterSec >= 1 && blocked.retryAfterSec <= 60, "retry-after is sane");
assert.ok(rl.hit(`other:${Math.random()}`, 5, 60_000).ok, "independent buckets");

// --- client IP ------------------------------------------------------------
assert.strictEqual(rl.clientIpFromHeaders(new Headers({ "x-forwarded-for": "1.2.3.4" })), "direct",
  "must ignore XFF unless TRUST_PROXY=1");

console.log("security checks passed");
