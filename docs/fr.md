# Finnish Lakes (lacs de Finlande)

> **L'épaisseur de glace n'est jamais un avis de sécurité.** C'est une seule
> mesure, en un seul endroit du lac, faite tous les dix jours environ et
> souvent saisie un ou deux jours plus tard. La glace est plus mince ailleurs
> (courants, arrivées d'eau, sources, rives) et change en quelques heures. Ne
> vous fiez jamais à cette valeur, ni à une scène bâtie dessus, pour aller sur
> la glace. Renseignez-vous sur place et mesurez.

> **Jamais testé par une installation Gladys avec le vrai service pour
> l'instant.** Le module lui-même a été lancé à la main contre le vrai service
> le 01/01/2027 ; ses tests tournent contre un faux service. Vos retours sont
> bienvenus sur le forum Gladys.

Ce n'est pas non plus un système d'alerte aux crues : suivez les alertes
officielles finlandaises. Intégration non officielle, sans lien avec Syke, ni
approuvée par lui.

Source des données : **Institut finlandais de l'environnement (Syke), interface
d'hydrologie (Hydrologiarajapinta)**, sous licence
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Les niveaux d'eau
sont convertis dans le repère affiché.

## Ce que fait l'intégration

Dans les données de Syke, chaque **point** de mesure mesure **une seule** chose.
Chaque point choisi devient un appareil avec deux fonctions : sa valeur, et le
jour de la mesure.

| Appareil                | Valeur                                    | Rythme de la source                                   |
| ----------------------- | ----------------------------------------- | ----------------------------------------------------- |
| `Water level – …`       | cm, dans le repère nommé dans la fonction | une valeur par jour, affinée dans la journée          |
| `Water flow – …`        | m³/s (débit)                              | une valeur par jour, affinée dans la journée          |
| `Water temperature – …` | °C, en surface                            | une valeur par jour, surtout du printemps à l'automne |
| `Ice thickness (…) – …` | cm, épaisseur totale ; 0 a deux sens      | vers le 10, le 20 et le 30 du mois, en hiver          |

Le 01/01/2027, la source listait environ 950 points pour le niveau, 460 pour
le débit, 50 pour la glace et 36 pour la température de l'eau. Pour suivre
plusieurs grandeurs d'un même lac, choisissez plusieurs points.

**Repères de niveau.** Beaucoup d'échelles comptent depuis un zéro qui leur est
propre. Syke donne la correction vers les repères nationaux : l'intégration
l'ajoute et affiche le niveau en **N2000** (le repère finlandais actuel), sinon
en N60, N43, NN ou LN, plus anciens. Le nom de la fonction dit lequel :
`Water level (cm, N2000)`. Sans correction connue, c'est `Water level (cm,
local gauge zero)` (zéro local) : utile pour suivre les variations, pas pour
comparer deux lacs. Quand la première réponse de Syke ne donne aucun repère pour
un point, l'intégration redemande un jour plus tard avant d'afficher le niveau
ainsi : un tel point apparaît avec un jour de retard. Si Syke donne plus tard un
meilleur repère, une nouvelle fonction est ajoutée et l'ancienne s'arrête. Un
lac à 76,21 m d'altitude en N2000 affiche 7621 cm.

**Day of the measurement** (jour de la mesure) est un texte : `2026-12-31`, avec
une note si besoin :

- `(incomplete day)` : il manque des mesures ce jour-là, souvent parce que la
  journée n'est pas finie ; la valeur peut encore changer ;
- `(measured: no ice at this point)` : aucune glace mesurée, 0 cm réellement
  mesuré, à ce point seulement ;
- `(ice present, too weak to be measured)` : **il y a de la glace**, trop faible
  pour être mesurée. La source écrit alors 0, et l'intégration publie **0 cm**
  (voir plus bas) ;
- `(too old, not current)` : trop ancien, voir plus bas.

### 0 cm de glace ne veut pas dire « pas de glace »

Une épaisseur de 0 a **deux sens** : pas de glace à ce point, ou de la glace bien
présente mais trop faible pour être mesurée. Le nombre est le même : seul le
« jour de la mesure » les distingue. Gladys ne sait pas effacer une valeur : le 0
est donc publié aussi dans le second cas, sinon la dernière valeur, plus épaisse,
resterait.

**Ne bâtissez jamais de scène « lac libre » ni « glace sûre » sur ce nombre**,
quel que soit le seuil. « Épaisseur = 0 » se déclenche aussi quand il y a de la
glace.

### Affichez toujours le jour à côté de la valeur

Le tableau de bord montre un nombre sans sa date, et une épaisseur de glace peut
avoir deux semaines. Dans la boîte « Appareils », choisissez les **deux**
fonctions de l'appareil : la valeur et son « jour de la mesure » (un texte, sur sa
propre ligne). Dans le message d'une scène, ajoutez aussi ce texte. Les deux
lignes portent le nom de l'appareil ; vous pouvez les renommer dans la boîte.

## Configuration

1. Installez l'intégration depuis le store Gladys, ouvrez sa configuration.
   Gladys demande si elle peut connaître la position de votre maison (voir Vie
   privée).
2. Cliquez sur **Chercher des points**. Tapez un lac, une rivière ou une ville
   (`Kallavesi`, `Tampere` ; les accents sont facultatifs), ou laissez vide pour
   avoir les points les plus proches de chaque sorte, triés par distance depuis
   votre maison.
3. Copiez les numéros dans **Points**, séparés par des virgules, par exemple
   `2230, 473` (20 au maximum).
4. **Intervalle de lecture** : pour les niveaux et les débits, 6 heures par
   défaut, de 3 à 24 heures.
5. Enregistrez, puis ouvrez l'onglet **Découverte** et ajoutez les appareils
   voulus. Un point qui n'a pas donné de valeur récemment (la température de
   l'eau en hiver, la glace en été) y apparaît dès qu'il en donne une.

Le bouton **Tester les points** affiche la dernière valeur de chaque point et
son jour. Il ne lit le service que si une lecture est due de toute façon.

## Quand l'intégration lit

- Niveaux et débits : une fois par intervalle. Température de l'eau et glace :
  une fois par jour. Liste des points et repères de niveau : une fois par
  semaine. Un appel lit jusqu'à 15 points de la même sorte.
- Chaque installation ajoute jusqu'à 10 % à ces délais, pour qu'elles ne lisent
  pas toutes en même temps.
- L'instant de chaque tentative est écrit dans `/data` avant l'appel : un
  redémarrage, une reconnexion à Gladys ou une configuration enregistrée à
  nouveau ne fait pas lire plus tôt. Un point ajouté à la configuration est lu à
  la minute suivante.
- Une sorte de données en échec est réessayée après 10 minutes, puis 20, 40…
  jusqu'à son intervalle habituel ; les autres continuent. Après un « trop de
  requêtes » (429), tous les appels font une pause, de la durée demandée par le
  service (1 minute à 6 heures).

## Ce qui est publié, et ce qui ne l'est pas

- Une valeur est actuelle pendant **3 jours** pour les niveaux, les débits et la
  température de l'eau, et **14 jours** pour la glace, comptés en jours du
  calendrier finlandais. Au-delà, elle n'est plus publiée, et le « jour de la
  mesure » indique `(too old, not current)`. Le tableau de bord affiche « Pas de
  valeur récente » à la place d'un nombre reçu il y a plus de 48 heures (réglage
  par défaut de Gladys), mais Gladys garde le dernier nombre, et une scène peut
  encore le lire.
- Une mesure est publiée une seule fois : ni chaque jour, ni après une
  reconnexion. Seule une valeur encore actuelle, mais sur le point d'être masquée
  par ces 48 heures, est rafraîchie (toutes les 46 heures) : cela ajoute un point
  à l'historique et ne lance pas les scènes. Si vous avez raccourci le « Délai
  avant expiration d'un état » dans les réglages de Gladys, « Pas de valeur
  récente » peut s'afficher entre deux rafraîchissements.
- Un champ vide, un texte, une valeur hors limites ou un jour à venir est
  inconnu : ce n'est pas publié comme 0. Un vrai 0 (0,0 °C) l'est. La seule
  exception est la glace trop faible pour être mesurée, expliquée plus haut.
- Les valeurs que Syke signale comme peut-être fausses, ou calculées par un
  modèle, sont écartées. Les valeurs interpolées, estimées ou d'un second
  appareil sont gardées.
- Une page d'erreur, une réponse vide ou coupée ne change rien à ce qui est déjà
  connu : les appareils et leurs valeurs restent.
- Si l'horloge de la machine est en retard après un redémarrage, au point qu'une
  mesure semble venir d'un jour à venir, rien n'est publié pour ce point jusqu'à
  la prochaine lecture, qui apporte l'heure du service. Le statut le dit.

## Le statut

« Connecté » tant qu'au moins un point a une valeur actuelle et que le service
répond. Les valeurs étant journalières, une courte panne n'est pas montrée ;
après 3 échecs de suite et 6 heures, elle l'est : « non connecté » quand rien
d'autre n'a répondu depuis (la glace et la température de l'eau ne sont lues
qu'une fois par jour : elles ne cachent pas une panne des niveaux). Le statut
liste aussi les points sans valeur récente, les numéros inconnus, et les points
que Syke a retirés de sa liste : ceux-là ne sont plus lus, et leur appareil est
gardé.

## Limites

- 20 points au maximum.
- Ni prévision, ni seuil de crue, ni neige sur la glace.
- Pas de déclencheur de scène propre : les fonctions marchent avec les
  déclencheurs habituels de Gladys. Ne bâtissez jamais de scène « glace sûre » ni
  « plus de glace » sur l'épaisseur.
- Si `/data` est illisible (droits, erreur disque), le fichier n'est pas écrasé,
  il est relu toutes les 10 secondes, et la première lecture du service attend
  une heure. Le statut le dit.

## Vie privée

Ni compte, ni clé. Les appels ne portent que des numéros de points, une date et
un User-Agent qui nomme l'intégration. La position de votre maison sert
seulement dans l'intégration, quand vous cliquez sur « Chercher des points »,
pour calculer les distances : elle n'est ni envoyée à Syke, ni écrite dans les
journaux, ni stockée. Si vous refusez de la partager, la recherche par nom
marche quand même.

## Crédits et marques

Données : Institut finlandais de l'environnement (Syke), interface d'hydrologie
(Hydrologiarajapinta), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/),
[conditions](https://www.syke.fi/en/environmental-data/use-license-and-responsibilities)
(en anglais). Syke ne donne aucune garantie sur les données. « Syke » est un
nom ou une marque de l'Institut finlandais de l'environnement ; son logo n'est
pas utilisé ici. Intégration non officielle, sans lien avec Syke, ni approuvée
par lui. Voir `THIRD_PARTY_NOTICES.md`.
