/** Minimal, dependency-free owner consent page. The server enforces the result either way. */
export interface ConsentPageInput {
  connectionId: string;
  hostname: string;
  capabilities: {
    key: string;
    name: string;
    access: string;
    risk: string;
    granted: boolean;
    scopes: string[];
  }[];
  csrf: string;
  message?: string;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const ACCESS_LABEL: Record<string, string> = { READ: "قراءة", WRITE: "تعديل", EXECUTE: "تنفيذ" };

export function renderConsentPage(input: ConsentPageInput): string {
  const rows = input.capabilities
    .map(
      (capability) => `<tr>
      <td><input type="checkbox" name="grant" value="${escapeHtml(capability.key)}" ${capability.granted ? "checked" : ""} id="c-${escapeHtml(capability.key)}">
        <label for="c-${escapeHtml(capability.key)}"><code>${escapeHtml(capability.key)}</code></label>
        <div class="desc">${escapeHtml(capability.name)}</div></td>
      <td><span class="pill ${capability.access.toLowerCase()}">${escapeHtml(ACCESS_LABEL[capability.access] ?? capability.access)}</span></td>
      <td>${escapeHtml(capability.risk)}</td>
    </tr>`,
    )
    .join("");
  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>صلاحيات جاسم — ${escapeHtml(input.hostname)}</title>
<style>
  :root { color-scheme: dark; }
  body { margin:0; font-family: "Segoe UI", Tahoma, sans-serif; background:#071426; color:#e8eef7; }
  main { max-width: 760px; margin: 0 auto; padding: 32px 20px 64px; }
  h1 { font-size: 22px; margin: 0 0 6px; }
  p.lead { color:#9fb2c9; margin: 0 0 24px; line-height:1.7; }
  table { width:100%; border-collapse: collapse; background:#0c1f38; border-radius:14px; overflow:hidden; }
  th, td { text-align: right; padding: 12px 14px; border-bottom: 1px solid #16304f; vertical-align: top; }
  th { font-size: 13px; color:#9fb2c9; font-weight:600; }
  tr:last-child td { border-bottom: 0; }
  code { background:#12283f; padding:2px 6px; border-radius:6px; font-size:12.5px; }
  .desc { color:#8ea3bb; font-size:12.5px; margin-top:4px; }
  .pill { display:inline-block; padding:2px 9px; border-radius:999px; font-size:12px; }
  .pill.read { background:#123047; color:#7ec8ff; }
  .pill.write { background:#3a2f12; color:#ffd479; }
  .pill.execute { background:#3a1620; color:#ff9aa8; }
  .actions { display:flex; gap:12px; margin-top:22px; flex-wrap:wrap; }
  button { border:0; border-radius:12px; padding:12px 22px; font-size:15px; cursor:pointer; font-family:inherit; }
  button.primary { background:#d4af37; color:#0a1524; font-weight:700; }
  button.ghost { background:#12283f; color:#cfe0f3; }
  .note { margin-top:18px; color:#8ea3bb; font-size:13px; line-height:1.8; }
  .msg { background:#123047; padding:12px 14px; border-radius:10px; margin-bottom:16px; }
</style>
</head>
<body>
<main>
  <h1>صلاحيات جاسم في ${escapeHtml(input.hostname)}</h1>
  <p class="lead">هذه هي القدرات التي اكتشفها Connect فعليًا على نظامك. ما لا تحدده لن يستطيع جاسم تنفيذه، والتحقق من الصلاحية يتم على الخادم لا في هذه الصفحة.</p>
  ${input.message ? `<div class="msg">${escapeHtml(input.message)}</div>` : ""}
  <form method="post" action="/connect/${escapeHtml(input.connectionId)}">
    <input type="hidden" name="csrf" value="${escapeHtml(input.csrf)}">
    <table>
      <thead><tr><th>القدرة</th><th>النوع</th><th>المخاطر</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <div class="actions">
      <button class="primary" type="submit" name="action" value="save">حفظ الصلاحيات</button>
      <button class="ghost" type="submit" name="action" value="revoke" formnovalidate>إلغاء الاتصال بالكامل</button>
    </div>
  </form>
  <p class="note">إلغاء الاتصال يحذف بيانات الاعتماد المشفّرة ويوقف كل القدرات. موافقة المالك هنا لا تمنح جاسم إذنًا بالعمليات المالية نيابة عن المستخدم؛ كل عملية حساسة تحتاج تأكيدًا مستقلاً من المستخدم.</p>
</main>
</body>
</html>`;
}
