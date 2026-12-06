/**
 * Read-only: `npx tsx src/scripts/audit-publication-requirements.ts` with DATABASE_URL set.
 * Prints counts only (see lib/publication-audit.ts). Changes nothing.
 */
import { auditPublicationRequirements } from "../lib/publication-audit";

const audit = await auditPublicationRequirements();
console.log(JSON.stringify(audit, null, 2));
process.exit(0);
