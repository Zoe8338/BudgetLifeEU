import { CatalogView } from "@/components/CatalogView";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Products — BudgetLife.eu",
  description:
    "Browse and filter tracked own-brand products from Lidl, Action, Continente, Leroy Merlin, and Kaufland with per-country EUR prices, live brand filters, and shareable URLs.",
};

export default async function Products({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  return <CatalogView searchParams={sp} />;
}
