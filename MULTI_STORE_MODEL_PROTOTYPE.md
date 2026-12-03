# COMPTIVA — Prototype isolé du modèle multi-magasins

Date : 27 novembre 2026  
Branche : `comptiva/monthly-stability-audit`

## Fichiers

- `multi-store-model.js` : fonctions pures de validation du modèle d'organisation et de décision d'accès à un magasin.
- `multi-store-model.test.js` : tests Node.js sans dépendance externe.

## Structure attendue

- Organisation : `id`, `ownerUid`, `status`.
- Magasin : `id`, `organizationId`, `status`.
- Membre : `uid`, `organizationId`, `role` (`owner` ou `seller`), `status`, `storeIds`, et permissions facultatives.

Le prototype impose une seule adhésion propriétaire correspondant à `organization.ownerUid`, des identifiants uniques, des magasins rattachés à la bonne organisation et des affectations vendeurs vers des magasins existants. Un vendeur doit être affecté à au moins un magasin. Il ajoute `validateOperationRecord` : chaque opération métier doit porter un ID, l'organisation, le magasin, l'auteur initial et une date de création valide. Une modification doit aussi porter ensemble `updatedBy` et `updatedAt`, et l'auteur de l'action doit correspondre à l'acteur authentifié fourni au contrôle.

## Matrice provisoire des droits

- Patron propriétaire actif : lecture de tous les magasins de son organisation et droits de gestion prévus dans le prototype.
- Vendeur actif : opérations quotidiennes dans ses magasins affectés (clients, produits/stock en lecture, ventes, dettes et remboursements), selon les permissions attribuées.
- Par défaut, le vendeur ne voit pas le tableau de bord financier, les rapports, les achats, les dépenses ni les indicateurs de bénéfice. Ces accès restent au patron.
- Un vendeur ne peut pas annuler une vente validée par défaut, gérer les membres ou accéder à un autre magasin.
- Les permissions personnalisées d'un vendeur ne peuvent que retirer des droits du socle vendeur ; elles ne peuvent jamais lui accorder une capacité réservée au patron.
- Une liste `permissions` explicite sur un membre vendeur réduit les droits par défaut ; elle ne peut pas élargir les actions autorisées par le rôle.

Les droits métier exacts restent à valider avant intégration. En particulier, les règles de suppression, correction, retour, inventaire et clôture de caisse doivent être précisées par action.

## Vérification exécutée

Commande prévue : `node multi-store-model.test.js`

Résultat du prototype exécuté dans un environnement JavaScript isolé avec assertions simulées compatibles Node.js : **185 assertions réussies à cette étape historique**, plus vérification syntaxique des deux fichiers. Les contrôles supplémentaires vérifient qu'une mise à jour ne peut pas réécrire l'ID, l'organisation, le magasin, l'auteur ou la date de création, qu'un vendeur ne peut pas modifier une vente validée, qu'une création ne peut pas prétendre avoir déjà été modifiée, que le validateur de mise à jour refuse une action de création et que les vendeurs n'accèdent pas aux rapports financiers, achats ou dépenses réservés au patron.

Scénarios couverts : modèle valide, accès patron aux deux magasins, vendeur dans son magasin, stock partagé dans son magasin, refus d'un autre magasin, refus d'annulation vendeur, utilisateur inconnu, membre suspendu, magasin d'une autre organisation, ID magasin dupliqué, propriétaire absent et permissions vendeur restreintes, auteur falsifié, organisation incorrecte, horodatage invalide, métadonnées de modification incomplètes, opération hors magasin affecté, organisation suspendue, action inconnue, élévation de rôle par permissions vendeur et gestion de membres interdite au vendeur, et validité des invitations vendeur (identité du patron, email normalisé, organisation, magasins, permissions et expiration), ainsi que la projection des fiches produits sans données de coût.

## Limites impératives

- Ce prototype n'est pas branché à `index.html`, Firebase Auth, Firestore ou Cloudflare Worker.
- Il ne protège aucune donnée réelle à ce stade. Une décision JavaScript côté client n'est jamais une frontière de sécurité.
- Les règles Firestore devront appliquer et tester indépendamment les mêmes contraintes avec l'identité authentifiée, l'appartenance, le rôle et l'affectation magasin.
- Les invitations disposent d'une validation de brouillon uniquement : l'envoi, le jeton à usage unique, l'acceptation Firebase et la révocation serveur restent à construire. Les validateurs de suspension, réactivation et affectation magasin sont également des contrats de prévalidation uniquement ; leur effet immédiat dépend d'une lecture serveur de l'adhésion courante à chaque opération protégée, et d'une transaction qui enregistre la modification et l'événement d'audit. Le prototype contient désormais des prévalidations de transferts et de réception, mais les transactions de stock, le journal d'audit immuable côté serveur, le mode hors ligne, la résolution des conflits multi-écrivains et la migration restent à construire.
- `projectSellerProduct` n'est qu'une projection JavaScript. Les règles Firestore ne masquent pas des champs d'un document autorisé : les données de coût doivent être séparées dans des documents/collections protégés, ou fournies via une projection serveur dédiée. Tant que ce découpage n'existe pas, donner au vendeur une lecture directe des documents produits contenant `purchasePrice` serait dangereux. Les champs d'auteur/date restent un contrat à imposer par un serveur de confiance : un navigateur ne peut pas garantir seul leur authenticité.
- Aucune donnée existante n'a été migrée ou modifiée. Aucune règle Firebase n'a été publiée. Aucun déploiement ni merge n'a été effectué.

## Étape suivante

Écrire les tests de règles Firestore exécutables dans l'émulateur, définir le contrôle serveur de l'adhésion courante et le protocole de migration. L'intégration aux opérations existantes ne doit commencer qu'après validation de ces contrôles.


## Complément — réception partielle des achats

Le prototype expose désormais `validatePurchaseStockReceipt` pour prévalider les réceptions successives d'un achat lié à un `productId` stable. Le cumul reçu ne peut pas dépasser la quantité commandée ; les IDs et clés d'idempotence sont contrôlés, et le helper calcule le reliquat et le stock théorique après réception. Ce contrôle reste une prévalidation pure : une transaction serveur doit relire les documents, ajouter le mouvement et incrémenter le stock atomiquement. Les achats non liés à un identifiant produit stable ne peuvent pas recevoir du stock par ce chemin.


## Retours clients

Le prototype expose `validateSaleReturn` et réserve `sales:return` au patron. Les retours cumulés sont bornés par les quantités et montants de la vente d'origine. Le remboursement d'une vente payée est limité au montant encaissé ; un retour sur vente à crédit sans remboursement antérieur réduit le crédit dû. Les quantités revendables et endommagées sont distinguées afin de ne remettre en stock que les unités revendables. Les ventes déjà remboursées via des règlements de dette sont bloquées jusqu'à un workflow spécifique. Toute écriture réelle doit être atomique côté serveur.


## Extension — confirmation vendeur, réception partielle et rappels

Le patron conserve la lecture et le contrôle de tous les magasins de son organisation, y compris les stocks, ventes, dettes, commandes/transferts, acceptations, refus, retards et historiques. Le vendeur ne reçoit que les droits opérationnels de son magasin affecté et ne voit pas les coûts d'achat ni le bénéfice réel.

Les droits vendeur `transfers:read` et `transfers:receive` permettent au vendeur affecté au magasin destinataire de consulter le transfert qui le concerne et de confirmer la livraison. Le patron peut lire les transferts de tous ses magasins. Le droit `transfers:receive` permet au vendeur affecté au magasin destinataire de confirmer une livraison. Il ne lui donne pas le droit de créer ou modifier le transfert initial. Chaque événement de réception distingue les quantités acceptées, refusées et endommagées ; seules les unités acceptées augmentent le stock du magasin destinataire. Les événements partiels s'additionnent jusqu'à la quantité expédiée. Les unités refusées ou endommagées ne sont pas ajoutées au stock et nécessitent une traçabilité dédiée pour tout retour physique.

`validateStockTransferReceiptEvent` est une prévalidation pure. Le backend doit, dans une transaction atomique, relire l'adhésion courante, le transfert, l'historique des réceptions et le stock ; empêcher les doublons ; ajouter l'événement ; créditer uniquement les unités acceptées ; actualiser le statut et enregistrer l'audit. Le patron doit pouvoir consulter l'ensemble des événements et motifs.

`buildStockTransferReminderSuggestion` prépare un message lorsque la date attendue (`expectedAt`) plus le délai de grâce est dépassée. Il ne l'envoie pas : un traitement planifié de confiance devra relire le transfert et l'adhésion, éviter les rappels en double et envoyer la notification au vendeur destinataire. L'envoi automatique réel n'est pas encore intégré ni testé.


**Dernière vérification locale du prototype (28 novembre 2026) :** 269 assertions réussies dans le harnais JavaScript isolé. Ce résultat porte uniquement sur les fonctions pures du prototype, pas sur l'application COMPTIVA connectée à Firebase.


## Extension — alertes de stock et présence des vendeurs

`classifyStoreStockAlert` renvoie un état rouge si le stock est nul ou inférieur/égal au seuil d'alerte du produit dans ce magasin, vert s'il est supérieur au seuil, et inconnu si les données sont invalides. Le patron doit consulter les alertes agrégées de tous ses magasins ; le vendeur ne consulte que les alertes du ou des magasins qui lui sont affectés. Le seuil doit être paramétrable par le patron et par produit/magasin. Cette fonction classe l'état mais n'envoie pas de notification.

`projectOwnerSellerPresence` prépare la vue patron de présence des vendeurs : connecté si un heartbeat serveur récent confirme une session active ; déconnecté uniquement après une déconnexion explicite ; sinon « connexion non confirmée » ou « présence inconnue ». Cela évite de confondre une perte de réseau, une fermeture brutale de l'application ou un téléphone éteint avec une déconnexion volontaire. Le serveur doit maintenir les heartbeats et l'heure de dernière activité, sécuriser les écritures et gérer les sessions multi-appareils. Ces fonctions restent des prévalidations/projections pures, non intégrées à l'application.


## Audit complémentaire — intégrité des magasins d'un transfert (28 novembre 2026)

Le validateur des événements de réception vérifie maintenant que le transfert persistant référence un magasin source et un magasin destinataire distincts, tous deux existants et rattachés à l'organisation courante. Une réception ne peut donc plus être prévalidée à partir d'un transfert sans magasin source, avec un magasin source inconnu ou avec le même magasin comme origine et destination.

Cinq tests de non-régression couvrent les magasins source/destination absents ou identiques, la source falsifiée dans l'historique et un événement historique daté dans le futur. Ils sont présents dans le fichier de test, mais leur exécution complète n'a pas encore été réalisée. La transaction serveur doit toujours relire le transfert et l'adhésion courante, vérifier l'historique et écrire réception, stock et audit de façon atomique.


## Correction — unicité de l'opération source dans le journal de stock (28 novembre 2026)

Le contrôle anti-rejeu des mouvements de stock vérifiait déjà les identifiants de mouvement et les clés d'idempotence, mais ne contrôlait pas le couple type de mouvement / opération source. Une même opération pouvait donc être représentée par un second mouvement avec un nouvel identifiant et une nouvelle clé. L'historique fourni pouvait également contenir des mouvements sans référence à l'opération source, ce qui affaiblissait le contrôle.

Le validateur exige maintenant, pour chaque mouvement historique, un type reconnu, un operationId, un magasin, un produit et un delta entier non nul. Il refuse les doublons d'opération pour un même type de mouvement, en plus des doublons d'identifiant et de clé d'idempotence. Deux assertions supplémentaires couvrent le rejeu sous un nouvel identifiant et l'historique sans référence source.

Cette correction durcit le contrat du journal ; elle ne prouve toujours pas que l'historique transmis est complet ni que l'opération source existe et correspond au mouvement. Le backend doit charger l'opération depuis Firestore, vérifier les liens propres à chaque type (vente, retour, achat, ajustement, expédition ou réception), puis appliquer opération, mouvement et stock dans une transaction atomique. Les tests complets n'ont pas été exécutés dans cette étape.


## Liaison réception d'achat / mouvement de stock

Le contrôle de liaison exige désormais les champs d'idempotence et l'horodatage de la réception, ainsi qu'un horodatage valide du mouvement associé. Il vérifie toujours l'identifiant de réception comme opération source, le magasin, le produit, l'auteur et la quantité exacte. Cela complète la prévalidation de réception partielle, sans remplacer la validation des droits ni la transaction serveur atomique.


## Liaison retour client / mouvement de stock

Le contrôle de liaison d'un retour exige désormais une date de création valide sur le retour et sur le mouvement de stock associé. Les retours entièrement endommagés restent sans mouvement ; lorsqu'une quantité est remise en stock, un mouvement positif correspondant exactement à cette quantité et au retour source est obligatoire.


## Vérification approfondie — intégrité du journal de stock et exécution complète (28 novembre 2026)

- Le validateur des mouvements vérifie désormais aussi les mouvements historiques : type et sens du mouvement, magasin existant dans l'organisation, auteur renseigné, date valide non future, identifiants/clé d'idempotence/opération source uniques. Une ancienne vente qui augmenterait le stock, un mouvement d'un magasin inconnu, un auteur absent ou une date future invalide l'historique fourni.
- Correction d'une déclaration double de `nowMs` dans le validateur de réception partielle d'achat.
- Correction du paramètre `now` manquant dans le validateur de restauration de stock après annulation, et contrôle chronologique entre la vente, l'annulation et le mouvement associé.
- Le lien d'annulation renvoie maintenant l'erreur de provenance explicite si l'auteur de l'annulation est falsifié.
- Les fixtures de tests ont été corrigées : état d'un transfert partiellement reçu, dates de référence déterministes, type de cible d'un événement dépense, identité du vendeur affecté et métadonnées des mouvements historiques.

**Exécution : 434 assertions réussies** dans le harnais JavaScript isolé de cette branche. Le fichier modèle compile, puis le fichier complet de tests s'exécute avec une couche d'assertions compatible pour `equal`, `deepEqual` et `ok`. Cette exécution ne constitue pas un lancement Node natif, Firebase Emulator, test de navigateur, test de transaction Firestore ou test multi-appareils.

Les mouvements restent un prototype non intégré à `index.html`. La transaction serveur doit encore charger l'opération source et l'historique de confiance, vérifier l'adhésion courante, puis écrire opération, mouvement, stock et événement d'audit atomiquement. Aucun accès Firebase ni aucune donnée de commerçant n'ont été modifiés.

## Point bloquant relevé — quantités décimales et compatibilité avec l’application principale (28 novembre 2026)

L’audit de `index.html` montre que le formulaire de vente accepte une quantité avec un pas de 0,01 et que le formulaire d’achat accepte également des quantités décimales. Le stock produit peut donc contenir des fractions (ex. 1,5 kg).

Le prototype multi-boutiques comporte encore plusieurs contrôles `Number.isSafeInteger` sur les quantités de vente, d’achat, de transfert, de réception, de stock, de retour et sur les deltas du journal de mouvements. Ces contrôles sont plus stricts que le comportement de l’application principale.

**Conséquence :** ne pas brancher le prototype aux opérations de production avant d’avoir défini une représentation décimale commune et corrigé les calculs cumulés (réceptions partielles, retours, transferts, ajustements et journal). Il faut conserver les montants financiers en GNF entiers sûrs, sans confondre quantité physique et montant monétaire.

**Décision de sécurité :** aucune conversion automatique des quantités existantes, aucun changement des données Firebase et aucune intégration silencieuse. Prévoir des tests spécifiques sur 0,1 + 0,2, 1,5 kg, réception partielle, stock insuffisant, retours fractionnaires, rejouabilité/idempotence et dépassement numérique avant toute activation.

Ce point est une incompatibilité confirmée par lecture du code ; il n’est pas encore corrigé dans le prototype.

## Tests de non-régression — refus temporaire des quantités fractionnaires dans le prototype (28 novembre 2026)

Trois garde-fous supplémentaires confirment que le prototype refuse explicitement une vente de 1,5 unité, un ajustement de stock de 0,5 et un mouvement de stock de -0,5. Ils complètent les contrôles déjà présents sur les transferts, réceptions et retours.

Ces tests ne déclarent pas les quantités décimales prises en charge : ils empêchent qu'une partie du modèle les accepte par accident alors que les calculs et autres validations restent entiers. La politique de précision et d'arrondi doit être définie avant une prise en charge complète. Les montants financiers en GNF restent distincts des quantités physiques.

 
## Audit quantités décimales — primitives préparatoires (28 novembre 2026)

Ajout de primitives pures de quantité à précision fixe de 0,01 unité :
- conversion quantité ↔ centièmes entiers ;
- validation des valeurs finies, non négatives/positives selon le contexte et limitées à deux décimales ;
- addition, soustraction et comparaison via les centièmes entiers, afin d'éviter les erreurs binaires telles que 0,1 + 0,2 ;
- rejet des dépassements de capacité des entiers sûrs.

Les montants financiers en GNF restent distincts et ne sont pas convertis par ces fonctions.

**Limite importante :** ces primitives sont ajoutées et testées, mais les validateurs métier existants n'ont pas encore tous été migrés vers elles. Le blocage de compatibilité des quantités décimales dans les opérations multi-magasin reste donc ouvert. Ne pas connecter le prototype aux ventes, achats, retours, transferts ou ajustements de stock avant cette migration complète et ses tests de bout en bout.

Exécution dans un environnement JavaScript isolé avec shim de compatibilité pour les assertions : 449 assertions vérifiées. Cela ne constitue pas un test navigateur, Node natif, Firebase Emulator, Firestore ou multi-appareils.


## Migration métier partielle des quantités décimales (28 novembre 2026)

Migration vers les primitives de précision fixe (0,01) dans les opérations suivantes :
- création et débit de transferts, contrôle du stock source ;
- réception partielle de transferts, ventilation accepté/refusé/endommagé et cumul de l'historique ;
- décrément de stock lors d'une vente ;
- création d'achat et réceptions partielles d'achat ;
- seuils d'alerte de stock ;
- mouvements de stock et liens de mouvements avec ventes, transferts et réceptions ;
- ajustements manuels de stock.

Les calculs de stock migrés utilisent les conversions en centièmes entiers pour les additions, soustractions et comparaisons sensibles aux erreurs binaires. Les montants financiers restent en GNF entiers.

Tests ajoutés : débit de transfert 1,50 sur 2,50 ; vente de 1,50 sur 8,00 ; réception partielle de transfert 0,30 (0,20 accepté, 0,10 refusé) ; réception d'achat 1,50 ; ajustement de stock 0,50. L'exécution isolée passe avec **456 assertions**.

**Travail restant avant intégration :**
- les retours clients et leur ventilation de quantités endommagées/remises en stock nécessitent une migration complète ; les calculs de montant GNF par quantité décimale doivent être définis et arrondis explicitement ;
- les retours fractionnaires et leur règle d'arrondi monétaire restent à traiter ;
- vérifier tous les validateurs, les données historiques et les opérations UI/API ;
- tests natifs, navigateur, Firebase Emulator, Firestore transactionnelle et multi-appareils non exécutés.

Ne pas connecter le prototype au flux de production tant que les opérations restantes ne sont pas migrées et testées de bout en bout.


### Annulation de vente : quantités décimales (28 novembre 2026)

- Les validateurs d'annulation acceptent maintenant les quantités physiques à 0,01 près, au lieu d'exiger un entier.
- La restauration du stock utilise l'arithmétique fixe en centi-unités (`addQuantities`), ce qui évite les erreurs binaires telles que 0,1 + 0,2.
- Le lien du mouvement d'annulation compare la quantité restaurée à la quantité vendue avec `quantitiesEqual`.
- Trois tests supplémentaires couvrent l'annulation d'une vente de 1,50 unité, la restauration de 4,25 à 5,75 unités et la correspondance du mouvement de 1,50.
- Les montants financiers restent en GNF entiers. Cette correction concerne le modèle multi-magasin prototype ; elle ne branche pas encore ce modèle aux opérations de l'application en production.



Correction complémentaire (28 novembre 2026) : la restauration du stock lors d'un retour client utilise désormais l'addition décimale à virgule fixe (`addQuantities`). Cela évite les dérives de calcul lorsque le stock avant retour est fractionnaire, même si les quantités de retour elles-mêmes restent limitées aux unités entières dans cette version du prototype. Un test couvre le cas 0,1 + 1 = 1,1. Cette correction ne constitue pas encore une prise en charge complète des retours fractionnaires ni de leur règle d'arrondi monétaire en GNF.

Correction complémentaire (28 novembre 2026) : le validateur de décrément de stock lors d'une vente accepte désormais aussi un stock existant fractionnaire (précision 0,01), au lieu d'exiger que le stock soit un entier. Le contrôle utilise `isValidQuantity`, et le calcul du stock restant conserve l'arithmétique fixe. Deux tests vérifient le cas 2,10 - 1,50 = 0,60 et le rejet d'une précision non prise en charge (2,125).

## Correction — ordre chronologique des retours (28 novembre 2026)

Le validateur refuse désormais un historique qui contient un retour daté après le retour en cours de validation, même si les deux dates restent antérieures à l'heure de référence. Cela empêche de valider un nouvel événement « plus ancien » en présence d'un événement ultérieur déjà enregistré. Un test de non-régression couvre ce cas. Le backend doit toujours charger l'historique complet depuis Firestore et sérialiser les retours concurrents dans une transaction ; ce contrôle JavaScript seul ne prévient pas les courses entre appareils.


**Vérification après correction chronologique (28 novembre 2026) :** 464 assertions réussies dans le harnais JavaScript isolé (shim de compatibilité pour les assertions et `structuredClone`). Le compteur de sortie du fichier de test a été aligné sur le nombre réellement exécuté. Aucun test navigateur, Node natif, Firebase Emulator, transaction Firestore ou multi-appareils n'a été exécuté.


## Correction — chronologie du mouvement de stock d'un retour (28 novembre 2026)

`validateSaleReturnMovementLink` exige désormais un acteur identifié sur le retour, vérifie que le mouvement de stock n'est pas antérieur à l'événement de retour et refuse un mouvement daté après l'heure de référence. Trois tests de non-régression couvrent ces cas. Cette validation reste une prévalidation : l'heure serveur et l'écriture atomique doivent être garanties côté backend.


## Correction — horodatage des retours entièrement endommagés (28 novembre 2026)

Le contrôle chronologique est maintenant exécuté avant la branche « aucun mouvement de stock requis ». Ainsi, un retour entièrement endommagé ne peut pas contourner le contrôle d'horodatage simplement parce qu'il ne réintègre aucun article en stock. Un test dédié couvre un retour futur sans mouvement. La validation de l'heure serveur reste une responsabilité du backend.


## Correction — cohérence du mode de paiement et de ses composantes (28 novembre 2026)

Le modèle de règlement accepte maintenant les deux champs espèces/mobile à zéro comme valeurs de compatibilité déjà écrites par le formulaire pour les ventes non mixtes. Si les composantes sont renseignées, elles doivent correspondre au moyen sélectionné : une vente espèces ne peut pas être ventilée en Mobile Money, et inversement pour Orange Money/Mobile Money. Cinq assertions couvrent les valeurs historiques à zéro, les répartitions valides et deux répartitions incohérentes. Cette validation ne connecte aucun opérateur de paiement et ne remplace pas un rapprochement bancaire réel.


## Correction — unicité de l'identifiant des remboursements de dette (29 novembre 2026)

La validation d'un nouveau paiement de dette vérifie désormais aussi que son identifiant métier n'existe pas déjà dans l'historique, indépendamment de la clé d'idempotence. Cela ferme le cas où une requête réutiliserait un ID existant avec une nouvelle clé. Une assertion dédiée couvre ce rejeu. Le backend doit toujours imposer une contrainte d'unicité transactionnelle sur l'ID et la clé d'idempotence.
