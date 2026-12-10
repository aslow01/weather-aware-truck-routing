/** Load weight field: accepts `35000` or `35,000`; reformatted with commas on blur. */

const GROUPED = /^[0-9]{1,3}(,[0-9]{3})+$/;

/** Text sent to the API (commas removed only when they are proper thousands separators). */
export function weightForApi(text: string): string {
  const t = text.trim();
  return GROUPED.test(t) ? t.replaceAll(",", "") : t;
}

/** Reformat on blur: digits only get thousands commas; anything else is left for the validator. */
export function formatWeightText(text: string): string {
  const t = weightForApi(text);
  if (!/^[0-9]{1,6}$/.test(t)) return text;
  return Number(t).toLocaleString("en-US", { maximumFractionDigits: 0 });
}
