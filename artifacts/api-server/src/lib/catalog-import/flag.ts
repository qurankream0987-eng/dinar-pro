/**
 * G-13: PDF-to-Product-Catalog switch. Default OFF everywhere in 1.0 (Owner G4: deferred, preserved):
 * only DINAR_CATALOG_IMPORT=true turns it on. Off → the routes are 404, the PDF body is never
 * parsed, old import cards are hidden and the client does not offer PDF upload. Retention keeps
 * running so files from earlier imports still expire on schedule.
 */
export function catalogImportEnabled() {
  return process.env.DINAR_CATALOG_IMPORT === "true";
}

/** Excel and CSV price lists through the same review (wholesale network, step 2); off by default. */
export function sheetImportEnabled() {
  return catalogImportEnabled() && process.env.DINAR_SHEET_IMPORT === "true";
}

/** A file of prices or quantities updates the products the supplier already has, after one tap; off by default. */
export const sheetUpdateEnabled = () => sheetImportEnabled() && process.env.DINAR_SHEET_UPDATE === "true";
/** Photos for a file's products: a ZIP, a column of links, or the phone; off by default. */
export const sheetPhotosEnabled = () => sheetImportEnabled() && process.env.DINAR_SHEET_PHOTOS === "true";
/** One barcode is one product: a new supplier of it starts from the photo and description already shown; off by default. */
export const sharedProductEnabled = () => sheetImportEnabled() && process.env.DINAR_SHARED_PRODUCT === "true";
/** The ready Excel file to fill in; off by default. */
export const sheetTemplateEnabled = () => sheetImportEnabled() && process.env.DINAR_SHEET_TEMPLATE === "true";
