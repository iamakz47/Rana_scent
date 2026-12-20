import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import { PageHeader } from "@/components/layout/page-header";
import { ButtonLink } from "@/components/ui/button";
import { localePath } from "@/i18n/config";
import { getDictionary, getLocale } from "@/i18n/dictionaries";
import { isSupabaseConfigured } from "@/lib/env";
import { createPublicClient } from "@/lib/supabase/public";
import { isServiceConfigured } from "@/lib/supabase/service";
import { isLiveCatalog } from "@/features/catalog/source";
import { CheckoutForm, type CheckoutPrefill } from "@/features/checkout/checkout-form";
import { createClient } from "@/lib/supabase/server";
import { accountsEnabled } from "@/features/account/config";
import { getCustomer } from "@/features/account/dal";
import { deemaAvailable, onlinePaymentsAvailable } from "@/features/payments/config";
import { onlineMethod } from "@/features/payments/service";
import { checkoutTester } from "@/features/checkout/testers";

export async function generateMetadata(): Promise<Metadata> {
  const dict = await getDictionary();
  return { title: dict.checkout.title, robots: { index: false, follow: false } };
}

async function Checkout() {
  // Payment availability is a request-time decision (settings can change).
  await connection();
  const [locale, dict] = await Promise.all([getLocale(), getDictionary()]);
  let online = false;
  let cod = false;
  let deema = false;
  let deliveryNote = "";
  if (isLiveCatalog() && isSupabaseConfigured()) {
    const { data } = await createPublicClient()
      .from("store_settings")
      .select("cod_enabled, online_payments_enabled, deema_enabled, delivery_note_ar, delivery_note_en")
      .eq("id", 1)
      .maybeSingle();
    online = Boolean(data?.online_payments_enabled) && onlinePaymentsAvailable() && isServiceConfigured();
    cod = Boolean(data?.cod_enabled);
    // deema shows only when the owner enabled it AND its credentials are set.
    deema = Boolean(data?.deema_enabled) && deemaAvailable() && isServiceConfigured();
    deliveryNote = (locale === "ar" ? data?.delivery_note_ar : data?.delivery_note_en) ?? "";
  }
  // Testers-only mode: everyone but signed-in staff sees "unavailable".
  const gate = await checkoutTester();
  if (!gate.allowed) {
    online = false;
    cod = false;
    deema = false;
  }
  if (!online && !cod && !deema) {
    return (
      <div className="rounded-[2rem] border border-dashed border-gold/50 px-6 py-20 text-center">
        <p className="font-display text-step-4 text-ink">{dict.checkout.unavailableTitle}</p>
        <p className="mx-auto mt-3 max-w-md text-ink-soft">{dict.checkout.unavailableBody}</p>
        <ButtonLink href={localePath(locale, "/cart")} className="mt-8" variant="outline">
          {dict.checkout.backToCart}
        </ButtonLink>
      </div>
    );
  }
  // Signed-in customers start with their profile and default address.
  let prefill: CheckoutPrefill | null = null;
  const customer = accountsEnabled() ? await getCustomer() : null;
  if (customer?.verified) {
    const supabase = await createClient();
    const [{ data: profile }, { data: address }] = await Promise.all([
      supabase.from("profiles").select("full_name, phone").eq("id", customer.id).maybeSingle(),
      supabase
        .from("customer_addresses")
        .select("recipient_name, phone, governorate, area, block, street, avenue, building, floor, apartment, notes")
        .eq("is_default", true)
        .maybeSingle(),
    ]);
    prefill = {
      customer_name: address?.recipient_name || profile?.full_name || "",
      phone: address?.phone || profile?.phone || "",
      email: customer.email,
      address: address ?? null,
    };
  }
  return (
    <>
      {gate.tester ? (
        <p role="status" data-testid="checkout-test-mode" className="mb-6 rounded-2xl border border-gold/40 bg-gold/8 px-4 py-3 text-step--1 text-ink">
          {dict.checkout.testMode}
        </p>
      ) : null}
      <CheckoutForm
      online={online}
      onlineProvider={online && onlineMethod() === "maakpay" ? "maakpay" : "tap"}
      deema={deema}
      cod={cod}
      deliveryNote={deliveryNote}
      prefill={prefill}
      />
    </>
  );
}

export default async function CheckoutPage() {
  const dict = await getDictionary();
  return (
    <>
      <PageHeader title={dict.checkout.title} />
      <div className="container-page pb-24 pt-8">
        <Suspense fallback={<div className="h-96 animate-pulse rounded-[2rem] bg-ink/5" />}>
          <Checkout />
        </Suspense>
      </div>
    </>
  );
}
