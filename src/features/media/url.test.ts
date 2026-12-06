import { afterEach, describe, expect, it, vi } from "vitest";
import { mediaUrl } from "./url";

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
