// -----------------------------------------------------------------------------
// The user-facing texts: the connection status and the action answers, in
// English and French. The source is named as its licence asks (CC BY 4.0: the
// licensor, the data, the licence, and that the values are converted).
// -----------------------------------------------------------------------------

import { DATUMS, OUTAGE_AFTER, QUANTITIES } from './constants.js';
import { finnishTime } from './model.js';

export const SOURCE = {
  en: 'Source: Finnish Environment Institute (Syke), Hydrology interface (Hydrologiarajapinta), CC BY 4.0, levels converted to the height system shown; unofficial integration.',
  fr: "Source : Institut finlandais de l'environnement (Syke), interface d'hydrologie (Hydrologiarajapinta), CC BY 4.0, niveaux convertis dans le repère affiché ; intégration non officielle.",
};

export const ICE_WARNING = {
  en: 'The ice thickness is one measurement at one place, several days old: it is never a safety advice. Never rely on it to go on the ice.',
  fr: "L'épaisseur de glace est une mesure en un seul endroit, vieille de plusieurs jours : ce n'est jamais un avis de sécurité. Ne vous y fiez jamais pour aller sur la glace.",
};

export const QUANTITY = {
  level: { en: 'water level', fr: "niveau d'eau" },
  flow: { en: 'water flow', fr: 'débit' },
  temperature: { en: 'water temperature', fr: "température de l'eau" },
  ice: { en: 'ice thickness', fr: 'épaisseur de glace' },
  list: { en: 'list of points', fr: 'liste des points' },
  datums: { en: 'height systems', fr: 'repères de niveau' },
};

/** Why a read failed, by SykeError kind. */
export function reason(kind) {
  switch (kind) {
    case 'limited':
      return { en: 'too many requests, paused', fr: 'trop de requêtes, en pause' };
    case 'server':
      return { en: 'service unavailable', fr: 'service indisponible' };
    case 'answer':
      return { en: 'unexpected answer', fr: 'réponse inattendue' };
    case 'http':
      return { en: 'refused by the service', fr: 'refusé par le service' };
    default:
      return { en: 'network error', fr: 'erreur réseau' };
  }
}

const names = (keys, lang) => keys.map((key) => QUANTITY[key][lang]).join(', ');
const HOURS = OUTAGE_AFTER / 3_600_000;

/** A published value with its unit: "7620 cm (N2000)", "14,01 m³/s". */
export function valueText(quantity, value, featureKey, lang) {
  const text = lang === 'fr' ? String(value).replace('.', ',') : String(value);
  if (quantity === 'flow') return `${text} m³/s`;
  if (quantity === 'temperature') return `${text} °C`;
  if (quantity === 'ice') return `${text} cm`;
  const system = [...DATUMS].find(([, key]) => key === featureKey)?.[0];
  return `${text} cm (${system ?? (lang === 'fr' ? 'zéro local' : 'local zero')})`;
}

export const T = {
  noPoint: {
    en: 'No point chosen: enter point numbers in the configuration. The "Search points" button finds them.',
    fr: 'Aucun point choisi : saisissez des numéros de points dans la configuration. Le bouton « Chercher des points » les trouve.',
  },
  paused: (until) => ({
    en: `The data service asked to slow down: paused until ${finnishTime(until)} (Finnish time).`,
    fr: `Le service de données a demandé de ralentir : en pause jusqu'à ${finnishTime(until)} (heure finlandaise).`,
  }),
  ok: ({ points, fresh }) => ({
    en: `${points} point(s), ${fresh} with a current value.`,
    fr: `${points} point(s), dont ${fresh} avec une valeur actuelle.`,
  }),
  outage: (keys) => ({
    en: `No read has worked for more than ${HOURS} hours (${names(keys, 'en')}): the values shown are the last ones known.`,
    fr: `Aucune lecture n'a réussi depuis plus de ${HOURS} heures (${names(keys, 'fr')}) : les valeurs affichées sont les dernières connues.`,
  }),
  failed: (key, kind) => ({
    en: `Last read of the ${QUANTITY[key].en} failed (${reason(kind).en}): tried again later.`,
    fr: `Dernière lecture en échec (${QUANTITY[key].fr} : ${reason(kind).fr}) : nouvel essai plus tard.`,
  }),
  notReadYet: { en: 'Nothing read yet.', fr: "Rien n'a encore été lu." },
  silent: (ids) => ({
    en: `No recent value for: ${ids.join(', ')} (many points only measure in some seasons).`,
    fr: `Pas de valeur récente pour : ${ids.join(', ')} (beaucoup de points ne mesurent qu'à certaines saisons).`,
  }),
  noSystem: (ids) => ({
    en: `No height system given for: ${ids.join(', ')}. Asked again a day later; if there is still none, the level is shown from the local zero of the gauge.`,
    fr: `Aucun repère de niveau donné pour : ${ids.join(', ')}. Redemandé un jour plus tard ; s'il n'y en a toujours pas, le niveau est affiché depuis le zéro local de l'échelle.`,
  }),
  clockLate: (ids) => ({
    en: `The clock of this machine looks late (measured on a day to come: ${ids.join(', ')}): nothing is published for these points until the next read.`,
    fr: `L'horloge de cette machine semble en retard (mesure datée d'un jour à venir : ${ids.join(', ')}) : rien n'est publié pour ces points jusqu'à la prochaine lecture.`,
  }),
  closed: (ids) => ({
    en: `No longer in the list of points that measure, not read: ${ids.join(', ')}. The device is kept.`,
    fr: `Retiré de la liste des points qui mesurent, non lu : ${ids.join(', ')}. L'appareil est gardé.`,
  }),
  unknown: (ids) => ({
    en: `Unknown point number(s): ${ids.join(', ')}.`,
    fr: `Numéro(s) de point inconnu(s) : ${ids.join(', ')}.`,
  }),
  invalid: (words) => ({
    en: `Not a point number: ${words.join(', ')}. The "Search points" button gives the numbers.`,
    fr: `Pas un numéro de point : ${words.join(', ')}. Le bouton « Chercher des points » donne les numéros.`,
  }),
  tooMany: (max) => ({
    en: `Only the first ${max} points are read.`,
    fr: `Seuls les ${max} premiers points sont lus.`,
  }),
  dataUnreadable: (code) => ({
    en: `The state file in /data cannot be read (${code}): it is not overwritten, and the first read waits an hour.`,
    fr: `Le fichier d'état dans /data est illisible (${code}) : il n'est pas écrasé, et la première lecture attend une heure.`,
  }),
  configFailed: (at) => ({
    en: `The configuration could not be read from Gladys: new try at ${finnishTime(at)} (Finnish time).`,
    fr: `La configuration n'a pas pu être lue depuis Gladys : nouvel essai à ${finnishTime(at)} (heure finlandaise).`,
  }),
  listUnavailable: {
    en: 'The list of points could not be read: try again later.',
    fr: "La liste des points n'a pas pu être lue : réessayez plus tard.",
  },
  noHome: {
    en: 'Type a lake, a place or a number. (The nearest points need the location of your house in Gladys.)',
    fr: 'Tapez un lac, un lieu ou un numéro. (Les points les plus proches demandent la position de votre maison dans Gladys.)',
  },
  noMatch: (query) => ({
    en: `No point matches "${query}".`,
    fr: `Aucun point ne correspond à « ${query} ».`,
  }),
};

/** Every quantity has its texts (checked at load: a missing one would show in a status). */
for (const key of QUANTITIES.keys()) {
  if (!QUANTITY[key]) throw new Error(`no text for ${key}`);
}
