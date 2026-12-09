// Readiness predicate shared by the sidecar /ready endpoint and its tests.
// A service is ready when every required pair has a live resident worker.
// Pairs loaded on demand beyond the required set are intentionally ignored:
// readiness judges the required set only, so a lazy load must never flip
// /ready to 503 (that regression kept containers permanently unhealthy).
export function isServiceReady(requiredPairs, residentPairs) {
  return requiredPairs.length > 0 && requiredPairs.every((p) => residentPairs.get(p)?.worker);
}
