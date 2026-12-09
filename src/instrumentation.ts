export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // Canonical taxonomy (brands, categories, attribute definitions) is a
    // curated seed, not crawler output: ensure it exists at every startup so
    // crawls can link brands/categories and the catalogue facets fill
    // automatically — no admin step required. Idempotent; existing rows are
    // never modified. Failures must not block startup (e.g. prisma db push
    // has not run yet); the admin "Seed taxonomy" action covers that case.
    try {
      const { seedTaxonomy } = await import("./lib/taxonomy.ts");
      const res = await seedTaxonomy();
      console.log(`[budgetlife] taxonomy ensured: ${res.brands} brands, ${res.categories} categories, ${res.translations} translations`);
    } catch (e) {
      console.warn("[budgetlife] taxonomy seed skipped:", e instanceof Error ? e.message : e);
    }
    const { startScheduler } = await import("./lib/scheduler.ts");
    startScheduler();
  }
}
