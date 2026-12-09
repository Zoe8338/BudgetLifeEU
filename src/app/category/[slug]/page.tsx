import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { CatalogView } from "@/components/CatalogView";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const category = await prisma.category.findUnique({ where: { slug } });
  if (!category) return { title: "Category — BudgetLife.eu" };
  return {
    title: `${category.name} — BudgetLife.eu`,
    description: `All tracked Lidl ${category.name.toLowerCase()} products across European shops, with per-country EUR prices and filters.`,
  };
}

export default async function CategoryPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { slug } = await params;
  const category = await prisma.category.findUnique({ where: { slug, isActive: true }, include: { parent: true } });
  if (!category) notFound();
  const sp = await searchParams;
  return (
    <>
      <nav aria-label="Breadcrumb" style={{ margin: "16px 0 -14px", fontSize: 13, color: "var(--muted)" }}>
        <Link href="/products">Products</Link>
        {category.parent ? (
          <>
            {" / "}
            <Link href={`/category/${category.parent.slug}`}>{category.parent.name}</Link>
          </>
        ) : null}
        {" / "}
        <span style={{ color: "var(--text)" }}>{category.name}</span>
      </nav>
      <CatalogView
        searchParams={sp}
        preset={{ categorySlug: category.slug, heading: category.name }}
      />
    </>
  );
}
