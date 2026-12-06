"use client";

import { useActionState, useId, useState } from "react";
import { format } from "@/i18n/format";
import { useAdminI18n } from "@/features/admin/i18n/client";
import { ActionMessage, idle, SubmitButton, type ActionResult } from "@/features/admin/ui/form";
import { adminButton, Checkbox, Field, Select, TextInput } from "@/features/admin/ui/primitives";
import { retryAllNotifications, retryNotification, saveEmailNotificationSettings, sendTestEmail } from "./actions";

export type EmailNotificationValues = {
  staff_email: string;
  extra_recipients: string[];
  staff_locale: string;
  order_notifications_enabled: boolean;
  customer_emails_enabled: boolean;
  low_stock_alerts: boolean;
};

const MAX_EXTRA = 5;

export function EmailNotificationSettingsForm({ values }: { values: EmailNotificationValues }) {
  const { locale, t } = useAdminI18n();
  const n = t.notify;
  const [state, action] = useActionState<ActionResult, FormData>(saveEmailNotificationSettings, idle);
  // Controlled fields: React resets a form after each submission, which would
  // otherwise wipe what the owner typed when the server rejects it.
  const [primary, setPrimary] = useState(values.staff_email);
  const [language, setLanguage] = useState(values.staff_locale);
  const [enabled, setEnabled] = useState(values.order_notifications_enabled);
  const [customers, setCustomers] = useState(values.customer_emails_enabled);
  const [lowStock, setLowStock] = useState(values.low_stock_alerts);
  // Stable keys so removing an address doesn't move typed text between inputs.
  const [extra, setExtra] = useState(() => values.extra_recipients.map((value, index) => ({ key: index, value })));
  const [nextKey, setNextKey] = useState(values.extra_recipients.length);
  const id = useId();

  return (
    <form action={action} className="space-y-5">
      <input type="hidden" name="locale" value={locale} />
      <Checkbox
        name="order_notifications_enabled"
        label={n.enabled}
        hint={n.enabledHint}
        checked={enabled}
        onChange={(e) => setEnabled(e.target.checked)}
      />
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_12rem]">
        <Field label={n.primary} htmlFor={`${id}-primary`} hint={n.primaryHint} error={state.fieldErrors?.staff_email}>
          <TextInput
            id={`${id}-primary`}
            name="staff_email"
            type="email"
            autoComplete="email"
            value={primary}
            onChange={(e) => setPrimary(e.target.value)}
            maxLength={254}
            dir="ltr"
            aria-invalid={Boolean(state.fieldErrors?.staff_email)}
          />
        </Field>
        <Field label={n.language} htmlFor={`${id}-locale`}>
          <Select id={`${id}-locale`} name="staff_locale" value={language} onChange={(e) => setLanguage(e.target.value)}>
            <option value="ar">{t.common.arabic}</option>
            <option value="en">{t.common.english}</option>
          </Select>
        </Field>
      </div>

      <fieldset className="space-y-3">
        <legend className="text-step--1 font-medium text-ink">{n.additional}</legend>
        <p className="text-[0.78rem] text-ink-soft">{n.additionalHint}</p>
        {extra.map((row, index) => (
          <div key={row.key} className="flex items-center gap-2">
            <label htmlFor={`${id}-extra-${row.key}`} className="sr-only">
              {format(n.recipientLabel, { number: index + 1 })}
            </label>
            <TextInput
              id={`${id}-extra-${row.key}`}
              name="extra_recipients"
              type="email"
              value={row.value}
              onChange={(e) => {
                const value = e.target.value;
                setExtra((rows) => rows.map((r) => (r.key === row.key ? { ...r, value } : r)));
              }}
              maxLength={254}
              dir="ltr"
              className="max-w-md"
            />
            <button
              type="button"
              className={adminButton("ghost", "sm")}
              onClick={() => setExtra((rows) => rows.filter((r) => r.key !== row.key))}
              aria-label={`${n.removeRecipient}: ${format(n.recipientLabel, { number: index + 1 })}`}
            >
              {n.removeRecipient}
            </button>
          </div>
        ))}
        {state.fieldErrors?.extra_recipients ? (
          <p role="alert" className="text-[0.78rem] text-[#86352b]">
            {state.fieldErrors.extra_recipients}
          </p>
        ) : null}
        {extra.length < MAX_EXTRA ? (
          <button
            type="button"
            className={adminButton("outline", "sm")}
            onClick={() => {
              setExtra((rows) => [...rows, { key: nextKey, value: "" }]);
              setNextKey((k) => k + 1);
            }}
          >
            {n.addRecipient}
          </button>
        ) : null}
      </fieldset>

      <div className="flex flex-wrap gap-x-8 gap-y-3 border-t border-ink/8 pt-4">
        <Checkbox name="customer_emails_enabled" label={n.customerEmails} checked={customers} onChange={(e) => setCustomers(e.target.checked)} />
        <Checkbox name="low_stock_alerts" label={n.lowStock} checked={lowStock} onChange={(e) => setLowStock(e.target.checked)} />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton size="sm">{n.save}</SubmitButton>
        <ActionMessage state={state} />
      </div>
    </form>
  );
}

export function TestEmailForm() {
  const { locale, t } = useAdminI18n();
  const [state, action] = useActionState<ActionResult, FormData>(sendTestEmail, idle);
  return (
    <form action={action} className="flex flex-wrap items-center gap-3">
      <input type="hidden" name="locale" value={locale} />
      <SubmitButton size="sm" tone="outline">
        {t.notify.testButton}
      </SubmitButton>
      <ActionMessage state={state} />
    </form>
  );
}

export function RetryNotificationForm({ emailId }: { emailId: string }) {
  const { locale, t } = useAdminI18n();
  const [state, action] = useActionState<ActionResult, FormData>(retryNotification, idle);
  return (
    <form action={action} className="inline-flex flex-wrap items-center gap-2">
      <input type="hidden" name="locale" value={locale} />
      <input type="hidden" name="email_id" value={emailId} />
      <SubmitButton size="sm" tone="outline">
        {t.notify.retry}
      </SubmitButton>
      <ActionMessage state={state} />
    </form>
  );
}

export function RetryAllNotificationsForm() {
  const { locale, t } = useAdminI18n();
  const [state, action] = useActionState<ActionResult, FormData>(retryAllNotifications, idle);
  return (
    <form action={action} className="flex flex-wrap items-center gap-3">
      <input type="hidden" name="locale" value={locale} />
      <SubmitButton size="sm">{t.notify.retryAll}</SubmitButton>
      <ActionMessage state={state} />
    </form>
  );
}
