// Regression tests for the Bergamot sidecar /ready predicate.
// The old implementation compared the number of resident pairs (including
// lazily loaded ones) against the required count, so any on-demand pair load
// permanently flipped /ready to 503 — the container healthcheck failed even
// though every required model was loaded and serving.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isServiceReady } from "../translate-service/readiness.mjs";

const pair = (worker) => ({ worker });

describe("isServiceReady (bergamot /ready)", () => {
  it("is ready when every required pair has a live worker", () => {
    const pairs = new Map([
      ["de-en", pair({})],
      ["fr-en", pair({})],
    ]);
    assert.equal(isServiceReady(["de-en", "fr-en"], pairs), true);
  });

  it("lazily loaded extra pairs never break readiness", () => {
    const pairs = new Map([
      ["de-en", pair({})],
      ["fr-en", pair({})],
      ["sk-en", pair({})],
      ["en-pl", pair({})],
    ]);
    assert.equal(isServiceReady(["de-en", "fr-en"], pairs), true);
  });

  it("a missing or dead required worker is not ready", () => {
    const pairs = new Map([
      ["de-en", pair({})],
      ["fr-en", pair(null)],
    ]);
    assert.equal(isServiceReady(["de-en", "fr-en"], pairs), false);
    assert.equal(isServiceReady(["de-en", "it-en"], new Map([["de-en", pair({})]])), false);
  });

  it("an empty required set is never ready", () => {
    assert.equal(isServiceReady([], new Map()), false);
  });
});
