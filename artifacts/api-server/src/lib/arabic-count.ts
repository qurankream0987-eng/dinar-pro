/** A counted noun as Arabic says it: one and two are words, 3–10 take the plural, 11 and up the singular. */
export function countAr(count: number, forms: { one: string; two: string; few: string; many: string }): string {
  if (count === 1) return forms.one;
  if (count === 2) return forms.two;
  const tail = count % 100;
  return `${count} ${tail >= 3 && tail <= 10 ? forms.few : forms.many}`;
}
