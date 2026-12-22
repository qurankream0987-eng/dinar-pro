/** G7: which connected businesses are Jassim's own drivers (set by the owner per market; none by default). */
export function jassimDriversPartnerIds(): string[] {
  return String(process.env.DINAR_CONNECT_JASSIM_DRIVERS_PARTNERS ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
}
export function isJassimDriversPartner(partnerId: string) {
  return jassimDriversPartnerIds().includes(partnerId);
}
