import { afterEach, describe, expect, it, vi } from "vitest";
import { isCutout, mediaUrl, mediaVariants } from "./url";

const envMock = vi.hoisted(() => ({
  isSupabaseConfigured: vi.fn(() => true),
  getSupabaseEnv: vi.fn(() => ({ url: "https://project.supabase.co", publishableKey: "key" })),
}));

vi.mock("@/lib/env", () => envMock);

afterEach(() => {
  vi.clearAllMocks();
  envMock.isSupabaseConfigured.mockReturnValue(true);
});

describe("mediaUrl", () => {
  it("serves a static asset straight from /public", () => {
    expect(mediaUrl({ bucket: "static", path: "images/hero.jpg" })).toBe("/images/hero.jpg");
  });

  it("joins a Supabase base URL without a trailing slash", () => {
    envMock.getSupabaseEnv.mockReturnValue({ url: "https://project.supabase.co", publishableKey: "key" });
    expect(mediaUrl({ bucket: "media", path: "library/abc.jpg" })).toBe(
      "https://project.supabase.co/storage/v1/object/public/media/library/abc.jpg",
    );
  });

  // Production has shipped with NEXT_PUBLIC_SUPABASE_URL carrying a trailing
  // slash. Supabase Storage tolerates the resulting double slash, but
  // Vercel's image optimizer rejects it outright (400
  // INVALID_IMAGE_OPTIMIZE_REQUEST), breaking every product photo on the
  // site. Never regress into emitting a double slash here.
  it("strips a trailing slash from the base URL so no double slash appears", () => {
    envMock.getSupabaseEnv.mockReturnValue({ url: "https://project.supabase.co/", publishableKey: "key" });
    const url = mediaUrl({ bucket: "media", path: "library/abc.jpg" });
    expect(url).toBe("https://project.supabase.co/storage/v1/object/public/media/library/abc.jpg");
    expect(url).not.toMatch(/[^:]\/\//);
  });

  it("strips multiple trailing slashes from the base URL", () => {
    envMock.getSupabaseEnv.mockReturnValue({ url: "https://project.supabase.co///", publishableKey: "key" });
    const url = mediaUrl({ bucket: "media", path: "library/abc.jpg" });
    expect(url).toBe("https://project.supabase.co/storage/v1/object/public/media/library/abc.jpg");
  });

  it("returns an empty string when Supabase isn't configured", () => {
    envMock.isSupabaseConfigured.mockReturnValue(false);
    expect(mediaUrl({ bucket: "media", path: "library/abc.jpg" })).toBe("");
  });
});

describe("mediaVariants", () => {
  it("builds a webp + jpg pair per width, next to the original", () => {
    envMock.getSupabaseEnv.mockReturnValue({ url: "https://project.supabase.co", publishableKey: "key" });
    const variants = mediaVariants({ bucket: "media", path: "library/abc.jpg" }, [320, 640], false);
    expect(variants).toEqual([
      {
        width: 320,
        webp: "https://project.supabase.co/storage/v1/object/public/media/library/abc-320.webp",
        fallback: "https://project.supabase.co/storage/v1/object/public/media/library/abc-320.jpg",
      },
      {
        width: 640,
        webp: "https://project.supabase.co/storage/v1/object/public/media/library/abc-640.webp",
        fallback: "https://project.supabase.co/storage/v1/object/public/media/library/abc-640.jpg",
      },
    ]);
  });

  it("uses a PNG fallback for assets with transparency", () => {
    envMock.getSupabaseEnv.mockReturnValue({ url: "https://project.supabase.co", publishableKey: "key" });
    const [variant] = mediaVariants({ bucket: "media", path: "library/abc.png" }, [320], true);
    expect(variant.fallback).toBe("https://project.supabase.co/storage/v1/object/public/media/library/abc-320.png");
  });

  it("returns no variants for a static asset, even with widths recorded", () => {
    expect(mediaVariants({ bucket: "static", path: "images/hero.jpg" }, [320, 640], false)).toEqual([]);
  });

  it("returns no variants when none have been generated yet", () => {
    expect(mediaVariants({ bucket: "media", path: "library/abc.jpg" }, null, false)).toEqual([]);
    expect(mediaVariants({ bucket: "media", path: "library/abc.jpg" }, [], false)).toEqual([]);
  });

  it("returns no variants when Supabase isn't configured", () => {
    envMock.isSupabaseConfigured.mockReturnValue(false);
    expect(mediaVariants({ bucket: "media", path: "library/abc.jpg" }, [320], false)).toEqual([]);
  });
});

describe("isCutout", () => {
  it("treats a photo with PNG fallbacks (alpha upload) as a cut-out", () => {
    const variants = mediaVariants({ bucket: "media", path: "library/abc.png" }, [320], true);
    expect(isCutout("https://x/abc.png", variants)).toBe(true);
  });

  it("keeps opaque studio shots (JPEG fallbacks, static JPEGs) on the multiply blend", () => {
    const variants = mediaVariants({ bucket: "media", path: "library/abc.jpg" }, [320], false);
    expect(isCutout("https://x/abc.jpg", variants)).toBe(false);
    expect(isCutout("/images/products/rana-tower.jpg")).toBe(false);
  });

  it("falls back to the file's own type when there are no variants", () => {
    expect(isCutout("https://x/abc.png")).toBe(true);
  });
});
