/** The sections of the business card, in the server's names (connect-merchant-turn.ts), with the words that reopen each. */
export const CONNECT_STORE_SECTIONS = [
  ["CATALOG", "الكتالوج", "كتالوج كونكت"],
  ["MODE", "وضع المشاركة", "وضع المشاركة"],
  ["AGREEMENTS", "الاتفاقيات", "اتفاقيات كونكت"],
  ["REPORTS", "التقارير", "تقارير كونكت"],
  ["TEAM", "الفريق", "فريق كونكت"],
] as const;
export type ConnectStoreSection = (typeof CONNECT_STORE_SECTIONS)[number][0];
export const connectStoreSection = (value: unknown) => CONNECT_STORE_SECTIONS.find(([key]) => key === value);
