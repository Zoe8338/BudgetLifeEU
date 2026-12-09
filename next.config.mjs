/** @type {import('next').NextConfig} */
const nextConfig = {
  // keep puppeteer-core out of the bundler — it resolves chromium at runtime
  serverExternalPackages: ["puppeteer-core"],
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "www.lidl.*" },
      { protocol: "https", hostname: "www.lidl.com.mt" },
    ],
  },
  experimental: {
    // Admin leaflet PDF uploads go through server actions; the default 1 MB
    // limit would reject multi-MB leaflets.
    serverActions: { bodySizeLimit: "80mb" },
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          // Only sent when the deployment terminates HTTPS everywhere.
          ...(process.env.ENABLE_HSTS === "1"
            ? [{ key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" }]
            : []),
        ],
      },
    ];
  },
};

export default nextConfig;
