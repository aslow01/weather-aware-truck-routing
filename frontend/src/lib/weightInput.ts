import { getLocale } from "../i18n/locale";
import { formatInteger } from "./format";

/**
 * Load weight field: accepts `35000` or the language's own grouping, and is reformatted that way on blur.
 * English groups with commas (`35,000`); Spanish and Portuguese with dots (`35.000`); French with a space.
 * Commas are always read as thousands separators when they are in the right places, so a link or a habit from
 * another language still works. A dot or a space is a separator only outside English, never a decimal point:
 * the weight is a whole number.
 */

const GROUPED_COMMA = /^[0-9]{1,3}(,[0-9]{3})+$/;
const GROUPED_DOT = /^[0-9]{1,3}(\.[0-9]{3})+$/;
const GROUPED_SPACE = /^[0-9]{1,3}([ \u00A0\u202F][0-9]{3})+$/;

/** Text sent to the API (separators removed only when they are proper thousands separators). */
export function weightForApi(text: string): string {
  const t = text.trim();
  if (GROUPED_COMMA.test(t)) return t.replaceAll(",", "");
  if (getLocale() !== "en") {
    if (GROUPED_DOT.test(t)) return t.replaceAll(".", "");
    if (GROUPED_SPACE.test(t)) return t.replace(/[ \u00A0\u202F]/g, "");
  }
  return t;
}

/** Reformat on blur: digits only get thousands separators; anything else is left for the validator. */
export function formatWeightText(text: string): string {
  const t = weightForApi(text);
  if (!/^[0-9]{1,6}$/.test(t)) return text;
  return formatInteger(Number(t));
}
