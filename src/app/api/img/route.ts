import { archiveImage, imageFileName, isAllowedProductImage, readStoredImage } from "@/lib/images";

export const dynamic = "force-dynamic";

// Image proxy: serves a stored copy from an approved retailer image host,
// downloading the image once if needed. The download uses SSRF-guarded fetch.
export async function GET(req: Request) {
  const u = new URL(req.url).searchParams.get("u");
  if (!u || !isAllowedProductImage(u)) return new Response("Bad request", { status: 400 });
  const img = readStoredImage(imageFileName(u));
  if (img) {
    return new Response(img.body as unknown as BodyInit, {
      headers: { "content-type": img.type, "cache-control": "public, max-age=86400", "x-content-type-options": "nosniff" },
    });
  }
  const name = await archiveImage(u);
  const stored = name ? readStoredImage(name) : null;
  if (stored) {
    return new Response(stored.body as unknown as BodyInit, {
      headers: { "content-type": stored.type, "cache-control": "public, max-age=31536000, immutable", "x-content-type-options": "nosniff" },
    });
  }
  return Response.redirect(u, 307);
}
