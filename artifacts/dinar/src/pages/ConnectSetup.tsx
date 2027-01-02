import { CopyValue } from "@/features/ai/StoreLinkCard";
import { StoreCodeSteps, readSetupLink } from "@/features/ai/store-code-steps";
import { InlineAlert } from "@/ui/Feedback";
import { Card, PageHeader } from "@/ui/Layout";

/** What the store owner sends to whoever built their site: one code and where it goes. No sign-in, nothing to submit. */
export default function ConnectSetupPage() {
  const setup = readSetupLink(window.location.hash);
  if (!setup) return <Card><InlineAlert tone="warning">الرابط ناقص. اطلب من صاحب المتجر أن يرسله مرة أخرى.</InlineAlert></Card>;
  const expired = setup.until && setup.until.getTime() < Date.now();
  return (
    <div className="mx-auto max-w-xl space-y-4 px-4" data-testid="connect-setup">
      <PageHeader title="رمز ربط متجر بجاسم" />
      <Card className="space-y-3">
        <p>صاحب المتجر <bdi dir="ltr" className="font-bold">{setup.host}</bdi> يطلب إضافة هذا الرمز ليثبت لجاسم أن المتجر له. الرمز لا يغيّر شكل الموقع ولا يفتح أي صلاحية.</p>
        {expired && <InlineAlert tone="warning">انتهت مدة هذا الرمز. اطلب رمزًا جديدًا من صاحب المتجر.</InlineAlert>}
        <h2 className="font-bold">1. انسخ الرمز</h2>
        <CopyValue value={setup.metaTag} label="رمز التحقق" testId="connect-setup-code" />
        <h2 className="font-bold">2. ضعه في الموقع</h2>
        <StoreCodeSteps platform={setup.platform} developer />
        <h2 className="font-bold">3. أخبر صاحب المتجر</h2>
        <p>بعد النشر يضغط صاحب المتجر «تحقق» في محادثته مع جاسم.</p>
        {setup.until && !expired && <p className="text-sm text-muted-foreground">الرمز صالح حتى {setup.until.toLocaleString("ar-u-nu-latn", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" })}.</p>}
      </Card>
    </div>
  );
}
