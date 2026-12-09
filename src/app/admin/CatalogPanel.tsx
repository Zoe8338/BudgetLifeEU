import Link from "next/link";
import { Fragment } from "react";
import { prisma } from "@/lib/db";
import { getDiagnostics } from "@/lib/diagnostics";
import { countryFlag } from "@/lib/format";
import {
  adminSeedTaxonomy,
  adminLinkBrands,
  adminBackfillEur,
  adminSaveBrand,
  adminMergeBrand,
  adminAssignBrand,
  adminSaveCategory,
  adminAssignCategory,
  adminSaveAttribute,
  adminSaveAttributeValue,
  adminReclassify,
  adminBackfillTaxonomy,
  adminAutoMapCategories,
  adminApplyCategoryMappings,
  adminMapSourceCategory,
  adminSetMappingStatus,
  adminSaveCategoryTranslation,
} from "./catalogActions";
import { getSourceCategoryStats } from "@/lib/sourcecategories";

// Admin "Catalogue" tab: taxonomy management (brands, categories, attributes),
// country/listing diagnostics and review queues. Everything here is opt-in —
// uncertain records are never auto-classified.

type BrandRow = { id: number; name: string; slug: string; parentId: number | null; _count?: { products: number } };

function brandTree(rows: BrandRow[]) {
  const roots = rows.filter((b) => !b.parentId);
  const kids = new Map<number, BrandRow[]>();
  for (const b of rows) if (b.parentId) kids.set(b.parentId, [...(kids.get(b.parentId) ?? []), b]);
  return { roots, kids };
}

function Stat({ label, value, hint, warn }: { label: string; value: number | string; hint?: string; warn?: boolean }) {
  return (
    <div className="card" style={{ padding: 14, ...(warn ? { borderColor: "#f0c9c9" } : {}) }}>
      <div className="title">{label}</div>
      <div style={{ fontSize: 24, fontWeight: 700 }}>{value}</div>
      {hint ? <div className="meta">{hint}</div> : null}
    </div>
  );
}

export async function CatalogPanel() {
  const [d, brands, categories, attributes, unknownBrandProducts, uncategorised, classStates, needsReview, scStats, unmappedSc, recentMappings] = await Promise.all([
    getDiagnostics(),
    prisma.brand.findMany({ orderBy: [{ parentId: "asc" }, { name: "asc" }], include: { _count: { select: { products: true } } } }),
    prisma.category.findMany({ orderBy: [{ displayOrder: "asc" }, { name: "asc" }], include: { _count: { select: { products: true } } } }),
    prisma.attributeDefinition.findMany({ orderBy: [{ displayOrder: "asc" }, { name: "asc" }], include: { category: true, _count: { select: { values: true } } } }),
    prisma.product.findMany({ where: { removed: false, brandId: null }, select: { erpNumber: true, brandName: true, brandSlug: true }, take: 10, orderBy: { lastSeen: "desc" } }),
    prisma.product.findMany({ where: { removed: false, categories: { none: {} } }, select: { erpNumber: true, title: true }, take: 10, orderBy: { lastSeen: "desc" } }),
    prisma.product.groupBy({ by: ["classificationState"], where: { removed: false }, _count: { _all: true } }),
    prisma.product.findMany({ where: { removed: false, classificationState: "needs_review" }, select: { erpNumber: true, title: true, brandName: true }, take: 10, orderBy: { lastSeen: "desc" } }),
    getSourceCategoryStats(),
    prisma.sourceCategory.findMany({
      where: { mappings: { none: { status: { in: ["approved", "pending"] } } } },
      select: { id: true, name: true, slug: true, path: true, countryCode: true, _count: { select: { products: true } } },
      orderBy: [{ countryCode: "asc" }, { name: "asc" }],
      take: 12,
    }),
    prisma.categoryMapping.findMany({
      orderBy: { updatedAt: "desc" },
      take: 10,
      select: {
        id: true, method: true, status: true, confidence: true,
        sourceCategory: { select: { name: true, countryCode: true } },
        category: { select: { name: true } },
      },
    }),
  ]);
  const classCount = (state: string | null) => classStates.find((s) => s.classificationState === state)?._count._all ?? 0;
  const classifiedTotal = classStates.reduce((sum, s) => sum + s._count._all, 0);
  const { roots, kids } = brandTree(brands);
  const catRoots = categories.filter((c) => !c.parentId);
  const catKids = new Map<number, typeof categories>();
  for (const c of categories) if (c.parentId) catKids.set(c.parentId, [...(catKids.get(c.parentId) ?? []), c]);

  const brandOptions = brands.map((b) => <option key={b.id} value={b.id}>{b.name}</option>);
  const categoryOptions = categories.map((c) => <option key={c.id} value={c.id}>{c.parentId ? `↳ ${c.name}` : c.name}</option>);

  return (
    <>
      <p className="meta">Canonical taxonomy + catalogue diagnostics. Original crawler labels (brandName/brandSlug/category) are preserved; canonical records only add structure.</p>

      <div className="toolbar">
        <form action={adminBackfillTaxonomy}>
          <button className="button" type="submit">Backfill brands &amp; categories (all steps)</button>
        </form>
        <form action={adminSeedTaxonomy}>
          <button className="button" type="submit">Seed taxonomy</button>
        </form>
        <form action={adminLinkBrands}>
          <button className="button" type="submit">Link products → canonical brands</button>
        </form>
        <form action={adminBackfillEur}>
          <button className="button" type="submit">Backfill EUR prices (next 500)</button>
        </form>
      </div>

      <h2 style={{ fontSize: 17, margin: "18px 0 8px" }}>Catalogue diagnostics</h2>
      <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))" }}>
        <Stat label="Products (active)" value={d.totalProducts} hint={`${d.removedProducts} removed`} />
        <Stat label="Products with ≥1 listing" value={d.productsWithListings} />
        <Stat label="Products without listings" value={d.productsWithoutListings} hint="historical catalogue entries" warn={d.productsWithoutListings > 0} />
        <Stat label="Listings total" value={d.totalListings} hint={`${d.listingsWithPrice} with price, ${d.listingsMissingPrice} without`} />
        <Stat label="Listings missing EUR price" value={d.listingsMissingEurPrice} hint="run the EUR backfill" warn={d.listingsMissingEurPrice > 0} />
        <Stat label="Products in 2+ countries" value={d.productsMultiCountry} />
        <Stat label="Duplicate product-country pairs" value={d.duplicateProductCountry} hint="must be 0 (DB constraint)" warn={d.duplicateProductCountry > 0} />
        <Stat label="Listings with invalid country code" value={d.invalidCountryCodes.length} hint={d.invalidCountryCodes.slice(0, 5).join(", ")} warn={d.invalidCountryCodes.length > 0} />
        <Stat label="Products without canonical brand" value={d.productsWithoutBrand} hint="review queue below" warn={d.productsWithoutBrand > 0} />
        <Stat label="Products without category" value={d.productsWithoutCategory} hint="review queue below" warn={d.productsWithoutCategory > 0} />
        <Stat label="Products not crawled in 60+ days" value={d.crawlerStaleProducts} />
      </div>

      <h2 style={{ fontSize: 17, margin: "18px 0 8px" }}>Listings per country</h2>
      <div className="table-scroll">
        <table className="pp-table">
          <thead>
            <tr><th>Country</th><th>Listings (= unique products)</th><th>Missing price</th></tr>
          </thead>
          <tbody>
            {d.perCountry.map((c) => (
              <tr key={c.code}>
                <td>{countryFlag(c.code)} {c.name} ({c.code})</td>
                <td>{c.listings}</td>
                <td>{c.missingPrice}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2 style={{ fontSize: 17, margin: "18px 0 8px" }}>Brands</h2>
      <div className="table-scroll">
        <table className="pp-table">
          <thead>
            <tr><th>Brand</th><th>Slug</th><th>Products</th><th>Parent</th><th>Rename / re-parent</th></tr>
          </thead>
          <tbody>
            {roots.map((b) => (
              <Fragment key={b.id}>
                <tr>
                  <td><strong>{b.name}</strong></td>
                  <td className="pp-code">{b.slug}</td>
                  <td>{b._count?.products ?? 0}</td>
                  <td>—</td>
                  <td>
                    <form action={adminSaveBrand} className="inline" style={{ display: "flex", gap: 6 }}>
                      <input type="hidden" name="id" value={b.id} />
                      <input name="name" defaultValue={b.name} style={{ width: 160 }} aria-label="Brand name" />
                      <select name="parent" defaultValue="" aria-label="Parent brand">
                        <option value="">(top level)</option>
                        {roots.filter((x) => x.id !== b.id).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                      </select>
                      <button className="button ghost" type="submit">Save</button>
                    </form>
                  </td>
                </tr>
                {(kids.get(b.id) ?? []).map((s) => (
                  <tr key={s.id}>
                    <td>↳ {s.name}</td>
                    <td className="pp-code">{s.slug}</td>
                    <td>{s._count?.products ?? 0}</td>
                    <td>{b.name}</td>
                    <td>
                      <form action={adminSaveBrand} className="inline" style={{ display: "flex", gap: 6 }}>
                        <input type="hidden" name="id" value={s.id} />
                        <input name="name" defaultValue={s.name} style={{ width: 160 }} aria-label="Sub-brand name" />
                        <select name="parent" defaultValue={String(s.parentId)} aria-label="Parent brand">
                          <option value="">(top level)</option>
                          {roots.filter((x) => x.id !== s.id).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                        </select>
                        <button className="button ghost" type="submit">Save</button>
                      </form>
                    </td>
                  </tr>
                ))}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>

      <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", marginTop: 12 }}>
        <form action={adminSaveBrand} className="card" style={{ padding: 14 }}>
          <div className="title">Create brand / sub-brand</div>
          <label className="field"><span>Name</span><input name="name" required maxLength={80} /></label>
          <label className="field"><span>Slug (optional)</span><input name="slug" maxLength={80} placeholder="auto from name" /></label>
          <label className="field"><span>Parent brand</span><select name="parent" defaultValue=""><option value="">(top level)</option>{brandOptions}</select></label>
          <button className="button" type="submit">Create</button>
        </form>
        <form action={adminMergeBrand} className="card" style={{ padding: 14 }}>
          <div className="title">Merge duplicate brands</div>
          <label className="field"><span>From (deleted)</span><select name="fromId" required>{brands.map((b) => <option key={b.id} value={b.id}>{b.name} ({b._count?.products ?? 0})</option>)}</select></label>
          <label className="field"><span>Into (kept)</span><select name="toId" required>{brands.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
          <button className="button danger" type="submit">Merge</button>
        </form>
        <form action={adminAssignBrand} className="card" style={{ padding: 14 }}>
          <div className="title">Assign product → brand</div>
          <label className="field"><span>ERP number</span><input name="erp" required maxLength={40} /></label>
          <label className="field"><span>Brand</span><select name="brandId" required><option value="">— none —</option>{brandOptions}</select></label>
          <button className="button" type="submit">Assign</button>
        </form>
      </div>

      {unknownBrandProducts.length ? (
        <div className="card" style={{ padding: 14, marginTop: 12 }}>
          <div className="title">Review: products without a canonical brand</div>
          <div className="meta" style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 8 }}>
            {unknownBrandProducts.map((p) => (
              <Link key={p.erpNumber} className="button ghost" href={`/admin?tab=products&q=${p.erpNumber}`} style={{ fontSize: 12, padding: "2px 8px" }}>
                {p.erpNumber} · {p.brandName || p.brandSlug || "no label"}
              </Link>
            ))}
          </div>
        </div>
      ) : null}

      <h2 style={{ fontSize: 17, margin: "18px 0 8px" }}>Categories</h2>
      <div className="table-scroll">
        <table className="pp-table">
          <thead>
            <tr><th>Category</th><th>Slug</th><th>Products</th><th>Rename / move</th></tr>
          </thead>
          <tbody>
            {catRoots.map((c) => (
              <Fragment key={c.id}>
                <tr>
                  <td><strong>{c.name}</strong></td>
                  <td className="pp-code">{c.slug}</td>
                  <td>{c._count?.products ?? 0}</td>
                  <td>
                    <form action={adminSaveCategory} className="inline" style={{ display: "flex", gap: 6 }}>
                      <input type="hidden" name="id" value={c.id} />
                      <input name="name" defaultValue={c.name} style={{ width: 160 }} aria-label="Category name" />
                      <select name="parent" defaultValue="" aria-label="Parent category">
                        <option value="">(top level)</option>
                        {catRoots.filter((x) => x.id !== c.id).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                      </select>
                      <input name="displayOrder" type="number" defaultValue={c.displayOrder} style={{ width: 70 }} aria-label="Display order" />
                      <label style={{ fontSize: 11, display: "flex", alignItems: "center", gap: 4 }}><input type="checkbox" name="isActive" defaultChecked={c.isActive} />active</label>
                      <button className="button ghost" type="submit">Save</button>
                    </form>
                  </td>
                </tr>
                {(catKids.get(c.id) ?? []).map((s) => (
                  <tr key={s.id}>
                    <td>↳ {s.name}</td>
                    <td className="pp-code">{s.slug}</td>
                    <td>{s._count?.products ?? 0}</td>
                    <td>
                      <form action={adminSaveCategory} className="inline" style={{ display: "flex", gap: 6 }}>
                        <input type="hidden" name="id" value={s.id} />
                        <input name="name" defaultValue={s.name} style={{ width: 160 }} aria-label="Subcategory name" />
                        <select name="parent" defaultValue={String(s.parentId)} aria-label="Parent category">
                          {catRoots.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                        </select>
                        <input name="displayOrder" type="number" defaultValue={s.displayOrder} style={{ width: 70 }} aria-label="Display order" />
                        <label style={{ fontSize: 11, display: "flex", alignItems: "center", gap: 4 }}><input type="checkbox" name="isActive" defaultChecked={s.isActive} />active</label>
                        <button className="button ghost" type="submit">Save</button>
                      </form>
                    </td>
                  </tr>
                ))}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>

      <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", marginTop: 12 }}>
        <form action={adminSaveCategory} className="card" style={{ padding: 14 }}>
          <div className="title">Create category / subcategory</div>
          <label className="field"><span>Name</span><input name="name" required maxLength={80} /></label>
          <label className="field"><span>Slug (optional)</span><input name="slug" maxLength={80} placeholder="auto from name" /></label>
          <label className="field"><span>Parent</span><select name="parent" defaultValue=""><option value="">(top level)</option>{categoryOptions}</select></label>
          <button className="button" type="submit">Create</button>
        </form>
        <form action={adminAssignCategory} className="card" style={{ padding: 14 }}>
          <div className="title">Assign product → category</div>
          <label className="field"><span>ERP number</span><input name="erp" required maxLength={40} /></label>
          <label className="field"><span>Category</span><select name="categoryId" required>{categoryOptions}</select></label>
          <button className="button" type="submit">Assign</button>
        </form>
      </div>

      {uncategorised.length ? (
        <div className="card" style={{ padding: 14, marginTop: 12 }}>
          <div className="title">Review: products without a category</div>
          <div className="meta" style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 8 }}>
            {uncategorised.map((p) => (
              <Link key={p.erpNumber} className="button ghost" href={`/admin?tab=products&q=${p.erpNumber}`} style={{ fontSize: 12, padding: "2px 8px" }}>
                {p.erpNumber} · {(p.title || "").slice(0, 30)}
              </Link>
            ))}
          </div>
        </div>
      ) : null}

      <h2 style={{ fontSize: 17, margin: "18px 0 8px" }}>Title classification</h2>
      <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))" }}>
        <Stat label="Classified (auto)" value={classCount("auto")} hint={`${classifiedTotal} of ${d.totalProducts} classified`} />
        <Stat label="Needs review" value={classCount("needs_review")} hint="conflicting evidence in title" warn={classCount("needs_review") > 0} />
        <Stat label="Manually verified" value={classCount("verified")} hint="survives re-classification" />
        <Stat label="Not yet classified" value={d.totalProducts - classifiedTotal} hint="run the batch below" warn={d.totalProducts - classifiedTotal > 0} />
      </div>

      <div className="toolbar" style={{ marginTop: 10 }}>
        <form action={adminReclassify}>
          <button className="button" type="submit">Re-classify (next 500)</button>
        </form>
      </div>

      {needsReview.length ? (
        <div className="card" style={{ padding: 14, marginTop: 12 }}>
          <div className="title">Review: conflicting classification evidence</div>
          <div className="meta" style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 8 }}>
            {needsReview.map((p) => (
              <Link key={p.erpNumber} className="button ghost" href={`/admin?tab=products&q=${p.erpNumber}`} style={{ fontSize: 12, padding: "2px 8px" }}>
                {p.erpNumber} · {(p.title || p.brandName || "").slice(0, 30)}
              </Link>
            ))}
          </div>
        </div>
      ) : null}

      <form action={adminSaveAttributeValue} className="card" style={{ padding: 14, marginTop: 12, maxWidth: 460 }}>
        <div className="title">Correct a product attribute value</div>
        <p className="meta">Saved values are marked verified and are never overwritten by re-classification. Leave the value empty to delete the stored value.</p>
        <label className="field"><span>ERP number</span><input name="erp" required maxLength={40} /></label>
        <label className="field"><span>Attribute</span><select name="attributeId" required>{attributes.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.dataType}{a.unit ? `, ${a.unit}` : ""})</option>)}</select></label>
        <label className="field"><span>Value</span><input name="value" maxLength={100} placeholder="e.g. 20 (number), Brushless (text), yes/no (boolean)" /></label>
        <button className="button" type="submit">Save verified value</button>
      </form>

      <h2 style={{ fontSize: 17, margin: "18px 0 8px" }}>Lidl source categories</h2>
      <p className="meta">Original category labels exactly as each national Lidl site reports them (identity = country + name; the source API has no category IDs). Mapped to canonical categories via approved mappings; unmapped names stay in the review queue below.</p>

      <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))" }}>
        <Stat label="Source categories" value={scStats.total} hint="across all countries" />
        <Stat label="Unmapped" value={scStats.unmapped} hint="need a canonical mapping" warn={scStats.unmapped > 0} />
      </div>

      <div className="toolbar" style={{ marginTop: 10 }}>
        <form action={adminAutoMapCategories}>
          <button className="button" type="submit">Auto-map from alias dictionary</button>
        </form>
        <form action={adminApplyCategoryMappings}>
          <button className="button" type="submit">Assign categories (next 500)</button>
        </form>
      </div>

      {scStats.byCountry.length ? (
        <div className="table-scroll" style={{ marginTop: 10 }}>
          <table className="pp-table">
            <thead>
              <tr><th>Country</th><th>Source categories</th><th>Unmapped</th></tr>
            </thead>
            <tbody>
              {scStats.byCountry.map((c) => (
                <tr key={c.code}>
                  <td>{countryFlag(c.code)} {c.code}</td>
                  <td>{c.total}</td>
                  <td>{c.unmapped}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="meta">No source categories captured yet — they appear as crawls run.</p>
      )}

      {unmappedSc.length ? (
        <div className="card" style={{ padding: 14, marginTop: 12 }}>
          <div className="title">Review: unmapped source categories</div>
          <table className="pp-table" style={{ marginTop: 8 }}>
            <thead>
              <tr><th>Country</th><th>Original name</th><th>Path</th><th>Products</th><th>Map to</th></tr>
            </thead>
            <tbody>
              {unmappedSc.map((sc) => (
                <tr key={sc.id}>
                  <td>{sc.countryCode}</td>
                  <td className="pp-code">{sc.name}</td>
                  <td className="pp-code" style={{ fontSize: 11 }}>{sc.path ?? "—"}</td>
                  <td>{sc._count?.products ?? 0}</td>
                  <td>
                    <form action={adminMapSourceCategory} style={{ display: "flex", gap: 6 }}>
                      <input type="hidden" name="sourceCategoryId" value={sc.id} />
                      <select name="categoryId" required aria-label={`Canonical category for ${sc.name}`}>
                        {categories.map((c) => <option key={c.id} value={c.id}>{c.parentId ? `↳ ${c.name}` : c.name}</option>)}
                      </select>
                      <button className="button ghost" type="submit">Map</button>
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {recentMappings.length ? (
        <div className="table-scroll" style={{ marginTop: 12 }}>
          <div className="title" style={{ marginBottom: 6 }}>Latest mappings</div>
          <table className="pp-table">
            <thead>
              <tr><th>Source</th><th>Country</th><th>Canonical</th><th>Method</th><th>Status</th><th>Review</th></tr>
            </thead>
            <tbody>
              {recentMappings.map((m) => (
                <tr key={m.id}>
                  <td className="pp-code">{m.sourceCategory.name}</td>
                  <td>{m.sourceCategory.countryCode}</td>
                  <td>{m.category.name}</td>
                  <td>{m.method} ({Math.round(m.confidence * 100)}%)</td>
                  <td>{m.status}</td>
                  <td style={{ display: "flex", gap: 4 }}>
                    {m.status !== "approved" ? (
                      <form action={adminSetMappingStatus}><input type="hidden" name="mappingId" value={m.id} /><input type="hidden" name="status" value="approved" /><button className="button ghost" style={{ fontSize: 11, padding: "2px 8px" }} type="submit">Approve</button></form>
                    ) : null}
                    {m.status !== "rejected" ? (
                      <form action={adminSetMappingStatus}><input type="hidden" name="mappingId" value={m.id} /><input type="hidden" name="status" value="rejected" /><button className="button ghost" style={{ fontSize: 11, padding: "2px 8px" }} type="submit">Reject</button></form>
                    ) : null}
                    {m.status !== "disabled" ? (
                      <form action={adminSetMappingStatus}><input type="hidden" name="mappingId" value={m.id} /><input type="hidden" name="status" value="disabled" /><button className="button ghost" style={{ fontSize: 11, padding: "2px 8px" }} type="submit">Disable</button></form>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      <form action={adminSaveCategoryTranslation} className="card" style={{ padding: 14, marginTop: 12, maxWidth: 460 }}>
        <div className="title">Add / edit category translation</div>
        <label className="field"><span>Category</span><select name="categoryId" required>{categories.map((c) => <option key={c.id} value={c.id}>{c.parentId ? `↳ ${c.name}` : c.name}</option>)}</select></label>
        <label className="field"><span>Language (2-letter code)</span><input name="language" required maxLength={2} pattern="[a-zA-Z]{2}" placeholder="de / fr / pt / ..." /></label>
        <label className="field"><span>Translated name</span><input name="name" required maxLength={120} placeholder="Elektrowerkzeuge" /></label>
        <button className="button" type="submit">Save translation</button>
      </form>

      <h2 style={{ fontSize: 17, margin: "18px 0 8px" }}>Technical attributes</h2>
      <div className="table-scroll">
        <table className="pp-table">
          <thead>
            <tr><th>Name</th><th>Type</th><th>Unit</th><th>Category scope</th><th>Filterable</th><th>Values stored</th></tr>
          </thead>
          <tbody>
            {attributes.map((a) => (
              <tr key={a.id}>
                <td>{a.name}</td>
                <td>{a.dataType}</td>
                <td>{a.unit ?? "—"}</td>
                <td>{a.category ? a.category.name : "All categories"}</td>
                <td>{a.filterable ? "yes" : "no"}</td>
                <td>{a._count?.values ?? 0}</td>
              </tr>
            ))}
            {attributes.length === 0 ? (
              <tr><td colSpan={6} className="meta">No attribute definitions yet — create one below (e.g. Voltage, number, V, scoped to Power Tools).</td></tr>
            ) : null}
          </tbody>
        </table>
      </div>

      <form action={adminSaveAttribute} className="card" style={{ padding: 14, marginTop: 12, maxWidth: 420 }}>
        <div className="title">Create attribute definition</div>
        <label className="field"><span>Name</span><input name="name" required maxLength={80} placeholder="Voltage" /></label>
        <label className="field"><span>Data type</span>
          <select name="dataType" defaultValue="number">
            <option value="number">number</option>
            <option value="text">text</option>
            <option value="boolean">boolean</option>
          </select>
        </label>
        <label className="field"><span>Unit (optional)</span><input name="unit" maxLength={20} placeholder="V" /></label>
        <label className="field"><span>Category scope</span><select name="category" defaultValue=""><option value="">All categories</option>{categoryOptions}</select></label>
        <label className="field"><span>Display order</span><input name="displayOrder" type="number" defaultValue={0} /></label>
        <label className="field" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <input type="checkbox" name="filterable" defaultChecked />
          <span>Filterable in the catalogue</span>
        </label>
        <button className="button" type="submit">Create</button>
      </form>
    </>
  );
}
