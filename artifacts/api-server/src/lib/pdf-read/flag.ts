/** «جاسم يقرأ PDF»: off by default; only DINAR_PDF_READ=true turns it on. */
export const pdfReadEnabled = (env: NodeJS.ProcessEnv = process.env) => env.DINAR_PDF_READ?.trim().toLowerCase() === "true";
