# Suivi des bugs — audit FeurDrop

Audit commencé le 20/10/2026 sur l'état `afbd9b9` (arbre propre, 189 tests serveur, 22 tests Swift).

Environnements réellement utilisés pour l'audit :

- **Serveur** : Node local + base de démonstration (`data/demo.db`, 141 colis en attente, 120 expéditeurs) ; tests `node --test`.
- **Site** : navigateur intégré, 1024×768, 1440×900 et 393×852 (taille iPhone 15 Pro). Le panneau du navigateur étant masqué, ses animations ne sont pas jouées image par image : les animations web sont jugées par mesure (code, minuterie) et non à l'œil.
- **Mac** : app compilée (Debug et Release), captures de la fenêtre (`-DropCapture`, `-DropFilm`), MacBook Air M4 (écran 60 Hz).
- **iOS** : simulateur « iPhone 15 Pro » (iOS 27) ; iPhone 16 : simulateur créé pour l'audit si l'environnement le permet. Les vrais iPhone ne sont pas branchés pendant l'audit.

Gravité : **Critique** (données, opérations sur les colis, accès, impression, sécurité) · **Élevée** (fonction importante inutilisable, chargement infini, suivi faux, synchro) · **Moyenne** (lenteur, comportement imprévisible, affichage faux) · **Mineure** (visuel, détail).

Statuts : `à corriger` · `corrigé, à vérifier` · `vérifié` (test exécuté, résultat noté) · `non reproduit` · `à tester sur l'appareil`.

## Tableau

| ID | Gravité | Plateforme | Écran / fonction | Résumé | Statut |
|---|---|---|---|---|---|
| B01 | Critique | Serveur (toutes) | Impression auto | Activer l'impression auto marque « imprimées » toutes les étiquettes en attente, sans les imprimer | vérifié (tests) |
| B02 | Moyenne | Site, iOS, Mac | Contrôle des dépôts | « Vérification bloquée 72 — dont 92 à constater » : le sous-ensemble dépasse le total | vérifié (site, Mac, iPhone) |
| B03 | Moyenne | Site, iOS, Mac | Dashboard (stock, compteurs) | Une lecture partie avant une action arrive après elle et ré-affiche l'ancienne valeur | vérifié (tests Swift ; site : scénario rejoué dans le navigateur) |
| B04 | Mineure | Site | Stats, revenus par jour | La plage de dates affichée compte un point à moitié caché (« 15 oct. » alors que le 1er point visible est le 16) | vérifié (« 16 oct. – 20 oct. » = premier et dernier points visibles) |
| B05 | Mineure | Site (1024 px) | Dashboard | Placeholder « Rechercher u… » tronqué ; titre « Contrôle des dépôts » sur deux lignes à cause de sa pastille | vérifié (« Rechercher » à 120 px ; titre sur une ligne) |
| B06 | Moyenne | Site | Réglages | Avec beaucoup d'expéditeurs, la page fait 50 000 px (dettes, espaces, prix, regroupement listés en entier, sans recherche) | vérifié (5 776 px, recherche, voir/replier) |
| B07 | Mineure | Site (mobile) | Contrôle des dépôts | Le numéro de suivi, information principale de la ligne, est tronqué | vérifié (deux moitiés égales) |
| B08 | Mineure | Serveur | Tarifs | Changer le tarif d'un expéditeur ne met pas à jour ses colis « spéciaux » en attente (ils suivent pourtant le tarif normal) | vérifié (test) |
| B09 | Moyenne | Serveur | Opérations rejouées | Les clés d'idempotence sont en mémoire : un renvoi après un redémarrage (déploiement) peut appliquer deux fois un ajout de colis | vérifié (test qui échoue avant, passe après) |
| B10 | Moyenne | iOS, Mac | Stats, gains par expéditeur | Anneau vide et « 0,00 € » tant que 40 % du bloc (anneau + légende) n'est pas à l'écran, alors que l'anneau est déjà visible | vérifié (iPhone 15 Pro) |
| B11 | Mineure | Mac | Réglages | Les interrupteurs activés (notifications) sont gris, comme éteints | vérifié (capture Mac) |
| B12 | Mineure | iOS | Contrôle des dépôts | Texte d'introduction et bandeaux « lecture coupée » écrasés à côté de leur bouton (6 à 8 lignes) | vérifié (iPhone 15 Pro ; Mac inchangé) |
| B13 | Mineure | iOS | Stats | « Revenus par semaine » passe sur deux lignes à cause de la plage de dates | vérifié (iPhone 15 Pro) |
| B14 | Mineure | Mac | Dashboard, expéditeurs | Une barre de défilement apparaît dans la liste alors que l'app les masque partout ailleurs | corrigé, à vérifier |
| N01 | — | Site | Navigation | La page s'est rechargée seule pendant l'audit | non reproduit : navigation lancée par le panneau du navigateur (type « navigate », sans référent), aucun code du site ne navigue vers `/` |
| N02 | — | Site | Lancement | Logo du lancement resté au milieu de l'écran | non reproduit : artefact du panneau masqué (aucune image dessinée), le logo se pose normalement (vérifié à 9 s) |

| B15 | Mineure | iOS | Contrôle des dépôts | Sous-titre des compteurs coupé (« inconnu, illisible ou en é… ») | corrigé, à vérifier |
| B16 | Moyenne | Serveur, site | Stock | « 1.5 » accepté : le stock pouvait contenir 1,5 pochette | vérifié (test) |
| B17 | Critique | iOS | Tournée (et toutes les confirmations) | La confirmation « Tout est posté ? » s'ouvre en bulle au-dessus de la barre d'onglets : un appui sur « Oui, tout est dropé » termine la tournée ET change d'onglet ; une fois, l'appui n'a atteint que la barre d'onglets (tournée non terminée) | vérifié (simulateur iPhone 15 Pro) |
| B18 | Moyenne | Serveur, site, iOS | Dettes « Payé » | Un colis drope entre l'affichage et l'appui sur « Payé » était marqué payé aussi : plus que le montant confirmé | vérifié (test) |
| B19 | Mineure | Serveur | Impression (app) | Confirmation d'impression renvoyée après un redémarrage : seconde fournée identique dans le menu de réimpression | vérifié (test) |
| B20 | Mineure | iOS, Mac | Dashboard | La bulle « +N € » des cartes « Aujourd'hui » / « Gagné au total » couvrait leur titre | vérifié (simulateur) |
| B21 | Mineure | iOS | Dashboard en tournée | « Annuler » : texte violet sur pastille violette sur carte violette, peu lisible | vérifié (simulateur) |
| N03 | — | iOS (simulateur) | Onglets, boutons | Des appuis semblaient ignorés | non reproduit : l'outil du simulateur applique les appuis avec retard (captures faites trop tôt) ; à confirmer sur l'iPhone |

## Détail

### B01 — Activer l'impression auto « imprime » tout le stock sans l'imprimer
- **Plateforme** : serveur, donc site, iOS et Mac (l'interrupteur est partout).
- **Reproduction** : avoir des étiquettes « À imprimer », activer l'impression auto → elles passent toutes « imprimées » (journal : « N étiquettes considérées comme imprimées »), disparaissent de « À imprimer » et comptent comme prêtes pour la tournée.
- **Cause** : `setAutoPrintEnabled` appelle `markPendingAsPrinted()` pour que l'agent ne sorte pas tout le stock d'un coup. Le moyen choisi falsifie l'état : rien n'a été imprimé.
- **Correction prévue** : à l'activation, mémoriser un point de départ (le dernier colis existant) ; la file automatique ne prend que les colis arrivés après. Le stock existant reste « À imprimer », à la main.

### B02 — Compteur « dont N à constater » incohérent
- **Reproduction** : contrôle des dépôts avec des colis UPS « à constater » en catégorie « non confirmé » → la carte « Vérification bloquée » affiche un « dont » plus grand que son total (72 / 92 dans la démo).
- **Cause** : le serveur compte `aConstater` sur toutes les catégories ; les interfaces l'affichent sous « bloquée ».
- **Correction prévue** : le serveur fournit aussi le nombre « à constater » parmi les bloqués ; les trois interfaces l'utilisent.

### B03 — Ancienne réponse qui écrase une action récente
- **Reproduction** (logique, fenêtre de quelques centaines de ms) : le rafraîchissement de fond (5 s) part, on appuie sur « + » du stock ou on drope un transporteur ; la réponse de l'action arrive, puis celle du rafraîchissement, partie avant : l'ancienne valeur revient jusqu'au rafraîchissement suivant.
- **Cause** : aucune lecture ne sait si une écriture est passée pendant qu'elle était en route (site : `loadStats`/`loadStock` ; app : `DashboardModel.refresh`).
- **Correction prévue** : un compteur d'écritures (celles qui modifient le dashboard) au niveau du client réseau ; une lecture qui a croisé une écriture est ignorée, celle qui suit l'écriture fait foi.

### B04 — Plage de dates du graphique « Revenus par jour »
- **Cause** : `visibleRange` arrondit au plus proche ; un point coupé par le bord compte comme visible.
- **Correction prévue** : ne compter que les points entièrement visibles.

### B05 — Textes tronqués sur le dashboard (1024 px)
- Placeholder « Rechercher u… » du champ expéditeurs ; « Contrôle des dépôts » passe sur deux lignes.

### B06 — Réglages interminable avec beaucoup d'expéditeurs
- Mesure : `document.scrollHeight` = 50 254 px en 393 px de large avec 120 expéditeurs (dettes 4 200 px, espaces 12 800 px, prix 24 000 px). En production (7 expéditeurs) la page reste courte, mais elle ne tient pas la croissance.
- **Correction prévue** : un champ de recherche commun aux sections par expéditeur, et la liste des dettes repliée au-delà de quelques lignes.

### B07 — Numéro de suivi tronqué (contrôle, mobile)
- « JJD014600010000… » : le numéro est ce qu'on cherche à lire.

### B08 — Tarif des spéciaux non suivi
- **Cause** : `updateSenderPrices` met à jour les types normal, LIT, BJ, pas « special ».

### B09 — Idempotence perdue au redémarrage
- **Cause** : `src/idempotence.js` garde les clés dans une `Map` du processus.
- **Correction prévue** : garder les clés (et la réponse) en base, 30 minutes, via une migration additive.

### Résultats des vérifications (lot 1)

- **B01** : `test/impression-auto.test.js` — l'étiquette d'avant l'activation reste `printed_at = NULL` et dans « À imprimer », l'agent ne la reçoit pas ; test « base déjà en impression auto » : au premier passage après déploiement, le repère se pose et rien d'ancien ne part.
- **B02** : serveur `aConstater 92 / aConstaterBloques 72 / bloque 72` ; site, Mac et iPhone affichent « dont 72 à constater ».
- **B03** : `LecturesTests.swift` — une lecture qui croise une écriture est déclarée périmée ; les écritures de fond (pages de suivi, « vu ») ne gèlent pas le dashboard.
- **B06** : hauteur de Réglages 50 254 → 5 776 px (393 px de large, 120 expéditeurs) ; recherche « lina » → 4 lignes ; « zzz » → message clair ; « Voir les 57 autres » / « Replier ».
- **B07** : « JJD0146000 / 100000429 » sur deux moitiés égales (coupure `<wbr>` au milieu, sans effet sur le copier-coller).
- **B08** : `test/poids.test.js` — un spécial à 4 € + 1 kg passe à 7 € quand le tarif normal passe à 6 €.
- **B09** : `test/blocages.test.js` — modules du serveur rechargés (redémarrage simulé), même clé renvoyée : réponse rejouée, 2 colis ajoutés et pas 4. Le test échoue sur l'ancien code.
- **B10–B13** : captures Mac (premier plan) et simulateur iPhone 15 Pro.
- Suite complète : 192 tests serveur, 24 tests Swift, lint OK.

### Résultats des vérifications (lot 2)

- **B16** : `test/operations.test.js` — `delta: 1.5` et `"abc"` → 400 ; `3` → 200.
- **B17** : reproduit deux fois sur le simulateur (une fois l'appui a changé d'onglet sans terminer la tournée, une fois il a terminé la tournée ET changé d'onglet). Les 15 confirmations de l'app passent en alerte centrée (`.alert`) : le fond et la barre d'onglets sont bloqués. Vérifié : « Oui, tout est dropé » termine la tournée (serveur : plus de tournée, 0 en attente) et l'app reste sur le Dashboard.
- **B18** : `test/operations.test.js` — l'écran a montré 4 €, un autre colis est dropé, « Payé » avec 4 € → 409 et rien n'est marqué ; avec 8 € → 2 colis marqués ; renvoyé → 0, sans erreur. L'app relit la liste après un refus.
- **B19** : `test/operations.test.js` — deux confirmations pour une fournée oubliée : une seule fournée.
- **B20** : captures image par image après un drop : la bulle se pose à cheval sur le coin de la carte, les titres restent lisibles.
- Opérations groupées ajoutées aux tests (aucun test ne les couvrait) : drop par transporteur, par expéditeur, sauf LIT, boîtes jaunes (stock BJ), drop en tournée limité au sac, modification et retrait d'un colis.

- **B03 (site)** : dans le navigateur, une lecture du stock ralentie de 1,2 s, « + » pendant ce temps : le serveur confirme −129, l'ancienne réponse (−130) arrive ensuite et est ignorée, l'écran reste à −129.

### Mesure des transitions de page (Mac, build optimisé)

- Parcours automatique des 8 pages, 2 fois, 27 s filmées : 51 images/s en moyenne, aucun gel au-delà de 55 ms (7 écarts entre 50 et 55 ms). Certaines pages tournent à 30 images/s une fois posées (le fond animé est volontairement à 30 images/s au repos). À regarder de plus près si une transition précise te paraît lente.

### Reste à tester sur tes appareils

- iPhone 15 Pro / 16 réels : les confirmations en alerte centrée (B17), les mises en page iPhone (B12, B13, B15, B20, B21). Testé seulement sur le simulateur.
- Mac : installer la nouvelle version (pas encore faite) pour B10, B11, B14 et les confirmations.

## Refonte du checker (20/10/2026)

| ID | Gravité | Plateforme | Écran / fonction | Résumé | Statut |
|---|---|---|---|---|---|
| C01 | Élevée | Serveur | Statuts La Poste / DPD / Colissimo | Un code d'évènement absent de la liste (DPD « Tri effectué en agence », etc.) n'était jamais lu, même avec un libellé explicite : « À vérifier » au lieu de « Posté confirmé » | vérifié (tests) |
| C02 | Critique | Serveur | Statuts La Poste | « Vous avez fait une demande d'affranchissement » sous un code physique aurait confirmé un dépôt | vérifié (tests : jamais une preuve, quel que soit le code) |
| C03 | Élevée | Serveur | Statuts (tous) | « Une enquête est en cours » sous un code d'incident (PB1) comptait comme une preuve de prise en charge | vérifié (tests : jamais une preuve, ne retire pas une preuve antérieure) |
| C04 | Élevée | Serveur, Mac | Lecture Mondial Relay | Un libellé de numéro un peu différent (« Numéro de colis : 78870015 ») ou une mise en page sur une ligne : toutes les pages en « autre numéro », jamais lues | vérifié (tests) ; lecture réelle sur le site MR par l'app Mac : 2 pages lues |
| C05 | Mineure | Serveur | Pages DHL | « Livré » seul n'était pas reconnu ; un résumé non daté en tête de page devenait un évènement | vérifié (tests) |
| C06 | Moyenne | Serveur, site, iOS, Mac | Contrôle | Numéro refusé / inconnu confondu avec « À vérifier » (pannes, délais) | vérifié : « Numéro incorrect » (tests, site, simulateur) |
| C07 | Moyenne | Serveur, site, iOS | Drop par transporteur | « Dropper » La Poste emportait aussi les spéciaux La Poste | vérifié : spéciaux à part, choix des transporteurs (tests, site, simulateur) |
| C08 | Élevée | Serveur | Lecture Mondial Relay | Sur 60 vrais colis : « Prise en charge de votre colis sur notre site logistique de … », « Colis en route vers le point de livraison », « 5 jours restants pour retirer le colis en Locker » non reconnus (un vrai dépôt retiré « hors délai ») | vérifié (60 pages réelles rejouées : 59 confirmés, 1 numéro inconnu de MR) |
| C09 | Élevée | Serveur | Lecture Mondial Relay | Les jours passés n'ont plus d'heure sur la page : une prise en charge « 09/10 » le jour de l'étiquette passait pour un ancien parcours (colis en enquête non confirmé) | vérifié (jour comparé au jour ; date affichée sans heure inventée) |
| C10 | Élevée | Serveur | Lecture Mondial Relay | Régression du lot précédent : numéro affiché sur 7 chiffres (« 9185908 ») refusé comme « autre numéro » | vérifié (page réelle) |

Ajouts : Redrop (migration v12 additive), règle « hors délai » (`CONTROLE_ARCHIVE_JOURS`, 7 j ; `CONTROLE_ARCHIVE_CALME_JOURS`, 2 j), tri « Pas encore scannés d'abord », recherche dans l'historique, filtre « Pas encore scannés » du portail, tous les transporteurs au choix pour l'impression auto.

Vérifications faites : 222 tests serveur, 25 tests Swift ; site (navigateur intégré, base de démo) : Redrop, choix des spéciaux, transporteurs de l'impression auto, recherche dans l'historique, filtre du portail ; simulateur iPhone 16 : liste, Redrop, choix des spéciaux ; app Mac (Debug) contre le serveur local : 2 pages Mondial Relay lues sur le vrai site (numéros de démo, donc « inconnu »).

Limites : aucun vrai numéro Mondial Relay pris en charge n'était disponible pour relire une page « trouvée » aujourd'hui (structure relevée le 09/10) ; UPS reste à la main sans son API officielle (lecture automatisée interdite par UPS, et ups.com refuse les accès automatisés) ; au premier passage après le déploiement, la règle « hors délai » retire d'un coup les anciens « pas encore scannés » sans nouvelle depuis 2 jours (base de démo : 37) — rien n'est supprimé, « Vérifier » les remet.

Essai réel du 20/10 (soir) : 60 vrais numéros Mondial Relay de ton serveur (relevé du 9/10), lus par l'app Mac sur le site officiel au rythme normal, contre une base locale ; puis 44 vrais numéros Colissimo / Chronopost relus par l'API officielle La Poste. Cas rencontrés : pris en charge en Point Relais, expédié / en traitement sur un site, en route vers le point de livraison, livré, à retirer en Locker, enquête et réclamation en cours, numéro réutilisé (ancien parcours puis nouvelle prise en charge), numéro inconnu de MR, numéro affiché sur 7 chiffres ; côté Colissimo : déposé, en transit, point de retrait, en livraison, livré, retour, refus, incident. Résultat après corrections : 59/60 MR confirmés (le 60e est inconnu de MR → « Numéro incorrect » à la 2e lecture), 44/44 La Poste confirmés. Pas de vrai numéro DPD ni UPS dans le relevé.

## Mémoire Railway (22/10/2026)

| ID | Gravité | Plateforme | Fonction | Résumé | Statut |
|---|---|---|---|---|---|
| M01 | Élevée (coût) | Serveur | Contrôle des dépôts | Un `Intl.DateTimeFormat` (objet ICU natif) créé à chaque date affichée : des milliers par lecture de la page, libérés seulement au ramasse-miettes. 20 lectures : 606 Mo de processus pour 62 Mo de tas JS (381 Mo de mémoire native libérée mais gardée). Explique les paliers 190 → 590 Mo vus sur Railway | corrigé (mesure locale : 224 Mo, et la page passe de 88 à 54 ms) |
| M02 | Moyenne (coût) | Serveur | Node dans un conteneur de 8 Go | Tas réglé sur 8 Go, ménage rare : la mémoire grimpe par paliers et ne redescend pas | corrigé (Dockerfile : jeune génération 4 Mo, tas plafonné à 384 Mo, `MALLOC_ARENA_MAX=2` ; mesure locale ~110–200 Mo au lieu de 365–600) |
| M03 | Mineure | Serveur | Bot de suivi | Chaque vérification de suivi restait en mémoire jusqu'au redémarrage | corrigé (sortie au bout de 30 min, reconstruite depuis la base) |
| M04 | Mineure | Serveur | Impression | Le PDF d'une fournée restait en mémoire jusqu'à la fournée suivante | corrigé (expire au bout de 15 min) |

Facturation de la période (API Railway, 27/09 → 22/10) : feurdrop3 8 378 GB-min (1,94 $), Bot_tlg_stats 5 046 (1,17 $, autre dépôt), discord-nitro 3 847 (0,89 $), snap-fm 1 705 (0,39 $), presence-discord 1 444 (0,33 $), suivi-colis 1 261 (0,29 $), boxerais 646 (0,15 $). Effet réel à mesurer après déploiement (déploiements Railway en pause au 22/10).

## Revue complète (27/12/2026)

| ID | Gravité | Plateforme | Fonction | Résumé | Statut |
|---|---|---|---|---|---|
| R01 | Élevée | Espace expéditeurs | Page d'erreur | Une demande mal formée montrait la pile d'erreur du serveur (chemins internes) | corrigé (test) |
| R02 | Moyenne | Serveur | Grandes demandes | Jusqu'à 8 Mo lus avant de savoir qui demande | corrigé : session d'abord (test) |
| R03 | Moyenne | Serveur | Contrôle des dépôts | Deux constats dans la même milliseconde : erreur 500 (et un test qui échouait par hasard) | corrigé (test) |
| R04 | Élevée | Site, iPhone | Copier | « Tout copier » et « Créer le lien » pouvaient annoncer « copié » sans rien copier : Safari n'accepte la copie que pendant l'appui | corrigé (essayé dans WebKit) |
| R05 | Moyenne | Site | Panneaux | Un seul des six se tirait vers le bas ; la page défilait derrière ; Échap en fermait plusieurs à la fois | corrigé : un seul fonctionnement (`ouvreFeuille`, `fermeFeuille`) |
| R06 | Moyenne | Site, téléphone | Itinéraire | Durée et distance coupées, adresses tronquées ; toucher un arrêt ne montrait rien, toucher un repère faisait quitter la carte | corrigé |
| R07 | Moyenne | Bordereaux, téléphone et tablette | Éditeur, comparateur | Étiquette écrasée par la liste des calques, page plus large que l'écran, bouton « Différences » sans effet | corrigé |
| R08 | Moyenne | Bordereaux, ordinateur | Liste | Recherche, filtres et noms de fichiers coupés | corrigé |
| R09 | Mineure | Site, iPhone | Champs | Zoom automatique sur les champs de moins de 16 px | corrigé |
| R10 | Mineure | Site | Dashboard | « − » proposé sans colis ajouté à la main ; « 0,00 €/h » après une tournée de quelques secondes ; montants et noms coupés à 1024 px et sur petit iPhone | corrigé (test) |
| R11 | Mineure | Site, espace expéditeurs | Graphiques | Libellés coupés au bord, zone vide au lieu de « Pas encore de données » | corrigé |
| R12 | Mineure | Espace expéditeurs | Messages, liste | Erreurs annoncées avec une coche verte, icône de recherche invisible, numéros de suivi coupés en deux | corrigé |
| R13 | Mineure | Éditeur | Export | « Erreur interne » quand Telegram ne donne pas le fichier | corrigé : la raison est dite (test) |
| R14 | Vitesse | Serveur | Graphiques, contrôle des dépôts | Chaque graphique convertissait la date de chaque colis ; les dimanches étaient comptés jour par jour | corrigé, mêmes réponses (4 200 colis : 12,3 → 2,9 ms par graphique, 35 → 21 ms pour le contrôle) |
| R15 | Vitesse | Site | Fichiers envoyés | Les commentaires du code partaient avec les pages | corrigé : script 93 → 75 Ko, styles 58 → 47 Ko, compressés (test : même code, mot à mot) |
| R16 | Moyenne | Bordereaux, téléphone | Liste, visionneuse | Une demi-étiquette visible, l'étiquette ouverte restait hors de l'écran, menu des catégories à moitié sorti, barre d'outils coupée | corrigé |
| R17 | Moyenne | Éditeur | Texte | Un texte en gras perdait son gras une fois modifié ; état d'enregistrement caché sur petit écran ; bandeau par-dessus les boutons ; mesures avec un point (« 99.8 ») | corrigé |
| R18 | Mineure | Comparateur, téléphone | Mise en page | Étiquettes minuscules, boutons sans effet hors du mode « Côte à côte » | corrigé |
| R19 | Moyenne | Site | Mode locker | Écran tout blanc au lieu de « Code pas encore arrivé » quand l'image d'avant finissait de charger | corrigé (essayé) |
| R20 | Mineure | Site | Suivi en direct | Une deuxième liste prenait la suite : le compteur restait sur le total de la première | corrigé (essayé) |
| R21 | Moyenne | Site | Contrôle des dépôts | Téléphone : numéro de suivi coupé en cinq morceaux ; toutes les lignes bleues au lieu de la couleur de leur statut ; textes coupés malgré la place libre | corrigé |
| R22 | Moyenne | Site | Coupure réseau | « En direct » affiché sur les Dépôts serveur injoignable ; Historique vide sans un mot ; Imprimé, locker et bordereaux restaient en panne au retour du réseau ; « Afficher plus » effaçait la liste des bordereaux | corrigé (essayé, réseau coupé puis rendu) |
| R23 | Mineure | Site, clavier | Itinéraire | Entrée sur la croix « Éviter » ouvrait l'arrêt au lieu de l'éviter | corrigé |
| R24 | Mineure | Site | Suivi, Réglages | Anneau « Répartition » découpé en 70 parts de 1 % et page de 7 200 px de haut ; colonnes des Réglages déséquilibrées | corrigé (9 parts + « Autres », 12 libellés puis un bouton) |
| R25 | Mineure | Site | « Tout vérifier » arrêté | Barre pleine et « 0 restants » alors que rien n'avait été vérifié | corrigé (test ajouté) |
| R26 | Mineure | Éditeur, tablette debout | Mise en page | Étiquette à 34 % entre deux panneaux presque vides ; le bandeau « Brouillon repris » recouvrait les panneaux | corrigé (93 à 110 %) |
| R27 | Mineure | Bordereaux, éditeur | Confirmations | Fenêtres grises du navigateur pour créer ou supprimer une catégorie et repartir de l'original | corrigé (feuille du site) |
| R28 | Majeure | Site, téléphone | En-tête | Une heure de drop prévue poussait le bouton Réglages hors de l'écran (jusqu'à 111 px dehors, depuis le 30/10) | corrigé (essayé à 12 largeurs) |
| R29 | Mineure | Site | Impression auto | « 0 étiquette en attente » alors que des étiquettes attendaient ; les sept transporteurs cochés un par un n'allumaient pas « Tous » | corrigé |
| R30 | Majeure | Site, « Réduire les animations » | Stats, Suivi | Les deux anneaux restaient vides, à « 0,00 € » et « 0 % », légende invisible | corrigé (essayé, tous les écrans) |
| R31 | Moyenne | Site, téléphone | Imprimé, Suivi, Dépôts | Nom de fichier (numéro de suivi) coupé sur 22 lignes sur 30 ; libellés de l'anneau tous pareils une fois coupés ; explication « en attente » coupée avant la fin | corrigé |
| R32 | Majeure | Comparateur | Une seule étiquette choisie | Comparée avec elle-même : « Aucune différence » affiché alors que la deuxième n'était pas encore choisie ; de même après en avoir retiré une | corrigé (une place vide invite à choisir) |
| R33 | Mineure | Site | Adresse inexistante | Page blanche « Cannot GET » | corrigé (retour au dashboard, test ajouté) |
| R34 | Mineure | Bordereaux, connexion, 320 px | États rares | Panneau « en chargement » sans fin pour une étiquette supprimée ; avec « Réduire les animations », l'erreur de connexion restait pendant la frappe ; « Tout imprimer » rogné à 320 px | corrigé |
| R35 | Moyenne | Site, réseau lent | Historique, Dépôts, Suivi, comparateur | Une réponse en retard remplaçait la bonne : lignes d'un autre filtre après « Plus », détail d'un autre colis, propositions d'une frappe précédente, « Liste injoignable » par-dessus une liste arrivée | corrigé (essayé avec des réponses retardées) |
| R36 | Moyenne | Bordereaux | Note d'une étiquette | Le texte tapé disparaissait si on choisissait une catégorie, si la lecture des codes se terminait ou si on changeait d'étiquette avant « Enregistrer » | corrigé |
| R37 | Majeure | Site | Tarifs des expéditeurs | Enregistrement échoué : le nouveau tarif restait affiché comme s'il était pris | corrigé (le tarif enregistré revient, le message le dit) |
| R38 | Mineure | Éditeur | Ouverture ratée | « Exporter » restait cliquable, et une modification aurait pu remplacer un brouillon jamais lu | corrigé |
| R39 | Moyenne | Suivi, éditeur | Échecs passés sous silence | « Vérification arrêtée » annoncé même si l'arrêt n'était pas passé ; « Repartir de l'original » semblait effacer un brouillon resté sur le serveur ; numéros écartés d'une liste signalés seulement dans la console | corrigé |
| R40 | Vitesse | Site, espace expéditeurs | Compression | Réglage d'origine de la bibliothèque : le navigateur recevait des styles plus lourds qu'avec l'ancienne compression (49,6 Ko au lieu de 46,9) | corrigé : styles 42,8 Ko, script 77,5 → 70,6 Ko (test) |

Vérifications : tous les écrans à 10 largeurs (320 à 1920 px) dans le moteur de Safari, plus de 500 clics automatiques sans erreur JavaScript, base vide et noms très longs, vraies étiquettes PDF fabriquées pour l'essai, réseau coupé, clavier. Pas d'iPhone réel.

Laissé tel quel : deux tests de l'éditeur (`editeur.test.js`, `editeur-images.test.js`) vérifient qu'un code transporteur d'origine ne peut pas être changé ; cette protection a été retirée exprès le 18/11 (877abd4), ils échouent donc depuis.
