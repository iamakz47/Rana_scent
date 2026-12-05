import Link from "next/link";
import { localePath, type Locale } from "@/i18n/config";
import { format } from "@/i18n/format";
import { formatDateTime, formatNumber } from "@/features/admin/format";
import type { AdminDictionary } from "@/features/admin/i18n/en";
import { Badge, Notice } from "@/features/admin/ui/primitives";
import type { EmailHealthView } from "@/features/notifications/admin-status";
import { canRetryEmail, emailProblemText, emailStatusTone } from "@/features/notifications/admin-view";
import { issueSeverity } from "@/features/notifications/health";
import { EmailNotificationSettingsForm, RetryAllNotificationsForm, RetryNotificationForm, TestEmailForm, type EmailNotificationValues } from "./forms";

// The "Email notifications" section of the settings page.

export type RecentNotification = {
  id: string;
  kind: string;
  to_email: string;
  status: string;
  attempts: number;
  error_code: string | null;
  last_error: string | null;
  created_at: string;
  accepted_at: string | null;
  delivered_at: string | null;
  next_attempt_at: string;
  order_id: string | null;
  orders: { number: number } | null;
};

const levelTone = { ok: "success", warning: "warning", error: "danger" } as const;

export function EmailHealthSummary({ health, locale, t }: { health: EmailHealthView; locale: Locale; t: AdminDictionary }) {
  const n = t.notify;
  const h = health.facts.health;
  const never = n.never;
  const schedulerRunning = !health.issues.includes("scheduler_down") && h?.scheduler_tick_at;
  const rows: Array<[string, string]> = [
    [n.provider, n.providerMode[health.facts.mode] ?? health.facts.mode],
    [n.lastDelivered, h?.last_delivered_at ? formatDateTime(h.last_delivered_at, locale) : never],
    [n.lastAccepted, h?.last_accepted_at ? formatDateTime(h.last_accepted_at, locale) : never],
    [n.scheduler, schedulerRunning ? format(n.schedulerOk, { time: formatDateTime(h!.scheduler_tick_at, locale) }) : n.schedulerDown],
    [n.deliveryTracking, health.facts.webhookConfigured ? n.trackingOn : n.trackingOff],
  ];
  if (h?.quota_monthly_used != null) rows.push([n.quota, formatNumber(h.quota_monthly_used, locale)]);

  return (
    <section aria-labelledby="email-health-title" className="space-y-3 rounded-2xl border border-ink/10 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="email-health-title" className="font-medium text-ink">
          {n.statusTitle}
        </h3>
        <Badge tone={levelTone[health.level]}>{n.level[health.level]}</Badge>
      </div>
      {health.issues.length === 0 ? (
        <Notice tone="success">{n.allGood}</Notice>
      ) : (
        <ul className="space-y-2">
          {health.issues.map((issue) => (
            <li key={issue}>
              <Notice tone={issueSeverity(issue) === "error" ? "danger" : "warning"}>{n.issues[issue] ?? issue}</Notice>
            </li>
          ))}
        </ul>
      )}
      <dl className="grid gap-x-6 gap-y-2 text-step--1 sm:grid-cols-2">
        {rows.map(([label, value]) => (
          <div key={label} className="flex flex-wrap justify-between gap-x-3 border-b border-ink/6 pb-1">
            <dt className="text-ink-soft">{label}</dt>
            <dd className="text-ink tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export function NotificationList({
  rows,
  locale,
  t,
  canRetry,
}: {
  rows: RecentNotification[];
  locale: Locale;
  t: AdminDictionary;
  canRetry: boolean;
}) {
  const n = t.notify;
  if (!rows.length) return <p className="text-step--1 text-ink-soft">{n.recentEmpty}</p>;
  return (
    <ul className="divide-y divide-ink/8 text-step--1">
      {rows.map((e) => {
        const problem = emailProblemText(e, n);
        const when = e.delivered_at
          ? format(n.deliveredAt, { time: formatDateTime(e.delivered_at, locale) })
          : e.accepted_at
            ? format(n.sentAt, { time: formatDateTime(e.accepted_at, locale) })
            : formatDateTime(e.created_at, locale);
        return (
          <li key={e.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
            <div className="min-w-0 space-y-1">
              <p className="flex flex-wrap items-center gap-2">
                <Badge tone={emailStatusTone(e.status)}>{n.statuses[e.status] ?? e.status}</Badge>
                <span className="text-ink">{n.kinds[e.kind] ?? e.kind}</span>
                {e.order_id && e.orders ? (
                  <Link href={localePath(locale, `/admin/orders/${e.order_id}`)} className="text-gold-deep underline-offset-2 hover:underline">
                    {format(n.orderLink, { number: e.orders.number })}
                  </Link>
                ) : null}
              </p>
              <p className="text-[0.75rem] text-ink-soft">
                {n.to}: <span dir="ltr">{e.to_email || n.noAddress}</span>
                {" · "}
                <time dateTime={e.delivered_at ?? e.accepted_at ?? e.created_at}>{when}</time>
                {e.attempts > 1 ? ` · ${format(n.attempts, { count: e.attempts })}` : ""}
              </p>
              {e.status === "retry_scheduled" ? (
                <p className="text-[0.75rem] text-ink-soft">{format(n.nextRetry, { time: formatDateTime(e.next_attempt_at, locale) })}</p>
              ) : null}
              {problem ? <p className="text-[0.75rem] text-[#86352b]">{problem}</p> : null}
            </div>
            {canRetry && canRetryEmail(e.status, e.kind) ? <RetryNotificationForm emailId={e.id} /> : null}
          </li>
        );
      })}
    </ul>
  );
}

export function EmailNotificationsSection({
  values,
  health,
  recent,
  locale,
  t,
}: {
  values: EmailNotificationValues;
  health: EmailHealthView;
  recent: RecentNotification[];
  locale: Locale;
  t: AdminDictionary;
}) {
  const n = t.notify;
  const failed = recent.some((e) => e.status === "failed");
  return (
    <div className="space-y-6">
      <EmailHealthSummary health={health} locale={locale} t={t} />
      <EmailNotificationSettingsForm values={values} />
      <section aria-labelledby="email-test-title" className="space-y-2 border-t border-ink/8 pt-4">
        <h3 id="email-test-title" className="font-medium text-ink">
          {n.testTitle}
        </h3>
        <p className="text-step--1 text-ink-soft">{n.testBody}</p>
        <TestEmailForm />
      </section>
      <section aria-labelledby="email-recent-title" className="space-y-3 border-t border-ink/8 pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 id="email-recent-title" className="font-medium text-ink">
            {n.recentTitle}
          </h3>
          {failed ? <RetryAllNotificationsForm /> : null}
        </div>
        <NotificationList rows={recent} locale={locale} t={t} canRetry />
      </section>
    </div>
  );
}
