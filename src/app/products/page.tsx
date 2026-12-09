import { CatalogView } from "@/components/CatalogView";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Products — BudgetLife.eu",
  description:
    "Browse and filter every tracked Lidl own-brand product — Parkside, Esmara, Crivit, Cien, SilverCrest, Livarno, Livergy, Dentalux — with per-country EUR prices, brand and category facets, technical filters and shareable URLs.",
};

export default async function Products({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  return <CatalogView searchParams={sp} />;
}
