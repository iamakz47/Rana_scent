import type { NextConfig } from "next";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), browsing-topics=()",
  },
];

const nextConfig: NextConfig = {
  cacheComponents: true,
  // Product and hero photos are pre-resized into WebP + fallback
  // derivatives at upload time (features/admin/media/process.ts) and served
  // straight from Supabase Storage's CDN via ResponsiveImage. Vercel's
  // Image Optimization API would otherwise count every unique
  // size/format/quality combination against a finite monthly quota — it
  // already broke every product photo on the site once, site-wide, when
  // that quota ran out. Disabling it here is a deliberate, permanent
  // guarantee (not just an unoptimized prop on each <Image>) that no future
  // usage can accidentally reintroduce that single point of failure.
  images: {
    unoptimized: true,
  },
  partialPrefetching: true,
  // Background cleanup (features/admin/media/cutout) runs IS-Net with the
  // native ONNX Runtime. Keep it out of the bundler, and ship only its Linux
  // x64 CPU library: the GPU providers alone are ~285 MB, over Vercel's
  // 250 MB function limit, and are never used there.
  serverExternalPackages: ["onnxruntime-node"],
  outputFileTracingIncludes: {
    // Loaded by the native binding as a shared library, which the file
    // tracer can't see.
    "/api/admin/media/cutout": [
      "./node_modules/onnxruntime-node/bin/napi-v*/linux/x64/libonnxruntime.so.1",
      "./node_modules/onnxruntime-node/bin/napi-v*/linux/x64/libonnxruntime_providers_shared.so",
    ],
  },
  outputFileTracingExcludes: {
    "*": [
      "node_modules/onnxruntime-node/bin/napi-v*/darwin/**",
      "node_modules/onnxruntime-node/bin/napi-v*/win32/**",
      "node_modules/onnxruntime-node/bin/napi-v*/linux/arm64/**",
      "node_modules/onnxruntime-node/bin/napi-v*/linux/x64/libonnxruntime_providers_cuda.so",
      "node_modules/onnxruntime-node/bin/napi-v*/linux/x64/libonnxruntime_providers_tensorrt.so",
    ],
  },
  poweredByHeader: false,
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      { source: "/:lang/admin/:path*", headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }] },
      { source: "/:lang/admin", headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }] },
      { source: "/:lang/account/:path*", headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }] },
      { source: "/:lang/account", headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }] },
    ];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
