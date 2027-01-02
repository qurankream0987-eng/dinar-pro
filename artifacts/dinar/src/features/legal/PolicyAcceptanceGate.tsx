import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { api, useAccount } from "@/account/Account";
import { friendlyError } from "@/lib/errors";
import { Button } from "@/ui/Button";
import { InlineAlert } from "@/ui/Feedback";
import { Sheet } from "@/ui/Sheet";

type Acceptance = { key: string; version: string; titleAr: string; status: "ACCEPTED" | "PENDING" };
const pathOf = (key: string) => (key === "privacy" || key === "terms" ? `/${key}` : `/policies/${key}`);

/**
 * Asks a signed-in account to accept the current policies when a version changed after it signed up.
 * The server decides what is pending and records exactly the versions listed here; nothing is accepted
 * without the button.
 */
export function PolicyAcceptanceGate({ userId }: { userId: string }) {
  const qc = useQueryClient();
  const { logout } = useAccount();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const queryKey = ["policy-acceptances", userId];
  const status = useQuery<Acceptance[]>({
    queryKey,
    queryFn: async () => (await api("/account/policy-acceptances")) as Acceptance[],
    staleTime: 300_000,
  });
  const pending = status.data?.filter((policy) => policy.status === "PENDING") ?? [];
  if (!pending.length) return null;
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (cause) {
      setError(friendlyError(cause));
    } finally {
      setBusy(false);
    }
  };
  const accept = () => run(async () => {
    try {
      for (const { key, version } of pending) await api("/account/policy-acceptances", "POST", { key, version });
    } finally {
      await qc.invalidateQueries({ queryKey });
    }
  });
  return (
    <Sheet
      open
      onOpenChange={() => undefined}
      hideClose
      width={440}
      title="حدّثنا سياسات جاسم"
      description="اقرأها ووافق عليها لتكمل استخدام جاسم."
      testId="policy-acceptance"
      footer={
        <div className="flex flex-col-reverse gap-2 sm:flex-row">
          <Button variant="secondary" block disabled={busy} onClick={() => void run(logout)} data-testid="button-policies-logout">تسجيل الخروج</Button>
          <Button block loading={busy} onClick={() => void accept()} data-testid="button-policies-accept">أوافق وأتابع</Button>
        </div>
      }
    >
      <ul className="space-y-2">
        {pending.map((policy) => (
          <li key={policy.key}>
            <Link href={pathOf(policy.key)} className="flex min-h-11 items-center font-semibold text-primary underline-offset-4 hover:underline" data-testid={`link-accept-${policy.key}`}>
              {policy.titleAr}
            </Link>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-sm leading-6 text-muted-foreground">
        إن لم توافق فيمكنك حذف حسابك من <Link href="/settings" className="font-semibold text-primary">الإعدادات</Link>.
      </p>
      {error && <div className="mt-3"><InlineAlert tone="danger">{error}</InlineAlert></div>}
    </Sheet>
  );
}
