import { fill, pluralForm } from "./index";
import { type Locale, getLocale } from "./locale";

/**
 * The words of the progress view and of the place suggestions. They live apart from the four main catalogs on purpose:
 * this module is a lazy chunk, loaded when the first trip is planned or the first place field is used, so the words
 * cost nothing at first paint. All four languages are here (Spanish neutral, "tú"; Portuguese of Brazil).
 */
type Entry = string | { one: string; other: string };

const en = {
  "step.places": "Finding the places",
  "step.routing": "Finding routes",
  "step.elevation": "Reading road elevation",
  "step.weather": "Reading the weather along the routes",
  "step.weatherN": { one: "Reading the weather at {count} checkpoint", other: "Reading the weather at {count} checkpoints" },
  "step.alerts": "Checking weather alerts",
  "step.ranking": "Ranking the routes",
  "routes.title": "Routes",
  "ranking.title": "Ranking routes…",
  "ranking.note": "The recommendation appears when every route has its weather.",
  "card.weatherWait": "Reading the weather…",
  "card.weatherIn": { one: "{count} checkpoint · {worst}", other: "{count} checkpoints · {worst}" },
  "announce.routes": { one: "{count} route found. Reading the weather.", other: "{count} routes found. Reading the weather." },
  "suggest.label": "Suggested places",
  "suggest.count": { one: "{count} suggestion. Use the up and down arrow keys, then Enter.", other: "{count} suggestions. Use the up and down arrow keys, then Enter." },
  "suggest.none": "No suggestions. You can still search for what you typed.",
} as const satisfies Record<string, Entry>;

export type ProgressKey = keyof typeof en;

const es: Record<ProgressKey, Entry> = {
  "step.places": "Buscando los lugares",
  "step.routing": "Buscando rutas",
  "step.elevation": "Leyendo la altitud del camino",
  "step.weather": "Leyendo el clima a lo largo de las rutas",
  "step.weatherN": { one: "Leyendo el clima en {count} punto de control", other: "Leyendo el clima en {count} puntos de control" },
  "step.alerts": "Revisando las alertas meteorológicas",
  "step.ranking": "Ordenando las rutas",
  "routes.title": "Rutas",
  "ranking.title": "Ordenando las rutas…",
  "ranking.note": "La recomendación aparece cuando cada ruta tiene su clima.",
  "card.weatherWait": "Leyendo el clima…",
  "card.weatherIn": { one: "{count} punto de control · {worst}", other: "{count} puntos de control · {worst}" },
  "announce.routes": { one: "Se encontró {count} ruta. Leyendo el clima.", other: "Se encontraron {count} rutas. Leyendo el clima." },
  "suggest.label": "Lugares sugeridos",
  "suggest.count": { one: "{count} sugerencia. Usa las flechas arriba y abajo, y Enter para elegir.", other: "{count} sugerencias. Usa las flechas arriba y abajo, y Enter para elegir." },
  "suggest.none": "Sin sugerencias. Aún puedes buscar lo que escribiste.",
};

const fr: Record<ProgressKey, Entry> = {
  "step.places": "Recherche des lieux",
  "step.routing": "Recherche des itinéraires",
  "step.elevation": "Lecture de l’altitude de la route",
  "step.weather": "Lecture de la météo le long des itinéraires",
  "step.weatherN": { one: "Lecture de la météo à {count} point de contrôle", other: "Lecture de la météo à {count} points de contrôle" },
  "step.alerts": "Vérification des alertes météo",
  "step.ranking": "Classement des itinéraires",
  "routes.title": "Itinéraires",
  "ranking.title": "Classement des itinéraires…",
  "ranking.note": "La recommandation s’affiche quand chaque itinéraire a sa météo.",
  "card.weatherWait": "Lecture de la météo…",
  "card.weatherIn": { one: "{count} point de contrôle · {worst}", other: "{count} points de contrôle · {worst}" },
  "announce.routes": { one: "{count} itinéraire trouvé. Lecture de la météo.", other: "{count} itinéraires trouvés. Lecture de la météo." },
  "suggest.label": "Lieux suggérés",
  "suggest.count": { one: "{count} suggestion. Utilisez les flèches haut et bas, puis Entrée.", other: "{count} suggestions. Utilisez les flèches haut et bas, puis Entrée." },
  "suggest.none": "Aucune suggestion. Vous pouvez quand même lancer la recherche avec votre texte.",
};

const pt: Record<ProgressKey, Entry> = {
  "step.places": "Procurando os locais",
  "step.routing": "Procurando rotas",
  "step.elevation": "Lendo a altitude da estrada",
  "step.weather": "Lendo o clima ao longo das rotas",
  "step.weatherN": { one: "Lendo o clima em {count} ponto de controle", other: "Lendo o clima em {count} pontos de controle" },
  "step.alerts": "Verificando os alertas meteorológicos",
  "step.ranking": "Classificando as rotas",
  "routes.title": "Rotas",
  "ranking.title": "Classificando as rotas…",
  "ranking.note": "A recomendação aparece quando cada rota tem o seu clima.",
  "card.weatherWait": "Lendo o clima…",
  "card.weatherIn": { one: "{count} ponto de controle · {worst}", other: "{count} pontos de controle · {worst}" },
  "announce.routes": { one: "{count} rota encontrada. Lendo o clima.", other: "{count} rotas encontradas. Lendo o clima." },
  "suggest.label": "Locais sugeridos",
  "suggest.count": { one: "{count} sugestão. Use as setas para cima e para baixo e Enter para escolher.", other: "{count} sugestões. Use as setas para cima e para baixo e Enter para escolher." },
  "suggest.none": "Sem sugestões. Você ainda pode buscar o que digitou.",
};

/** Exposed for the test that checks the four languages agree. */
export const progressCatalogs: Readonly<Record<Locale, Readonly<Record<ProgressKey, Entry>>>> = { en, es, fr, pt };

/** The message in the active language; a plural one picks `one` or `other` from `params.count`. */
export function tx(key: ProgressKey, params?: Readonly<Record<string, string | number>>): string {
  const entry = progressCatalogs[getLocale()][key];
  if (typeof entry === "string") return fill(entry, params);
  const count = params?.["count"];
  return fill(typeof count === "number" && pluralForm(count) === "one" ? entry.one : entry.other, params);
}
