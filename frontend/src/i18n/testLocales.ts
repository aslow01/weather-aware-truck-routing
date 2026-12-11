/** Test helper: all four catalogs loaded, and a way to run a block in one language. */
import { registerCatalog } from "./index";
import { es } from "./es";
import { fr } from "./fr";
import { pt } from "./pt";

registerCatalog("es", es);
registerCatalog("fr", fr);
registerCatalog("pt", pt);

export { withLocale } from "./locale";
export const ALL_LOCALES = ["en", "es", "fr", "pt"] as const;
