# COMPTIVA — Audit des achats, dépenses et annulations

Date : 28 novembre 2026  
Branche : `comptiva/monthly-stability-audit`

## Vérifications du code principal

Lecture de `index.html` sur la branche :

- **Achats :** le formulaire valide un montant positif et une quantité entière strictement positive. Le produit est rapproché par nom normalisé, et non par identifiant stable. Si plusieurs produits ont le même nom, l'achat est annulé ; si aucun produit n'est trouvé, l'achat est enregistré sans mouvement de stock. La provenance organisation/magasin/auteur n'est pas ajoutée.
- **Dépenses :** le formulaire valide la description et un montant positif, puis enregistre la dépense localement. Il ne lui ajoute pas de provenance normalisée ni d'écriture immuable de caisse.
- **Annulation de vente :** aucune fonction `cancelSale` ou `deleteSale` n'a été trouvée dans la zone de code inspectée ; la table des ventes affiche l'impression du reçu, sans action d'annulation. Il n'y a donc pas encore de flux complet d'annulation et de contre-écriture.

Ces constats ne prouvent pas l'absence absolue de tout autre mécanisme dans chaque partie de l'application, mais les opérations examinées ne démontrent pas une gestion multi-magasins auditable.

## Contrôles ajoutés au prototype isolé

- `validatePurchaseRecord` : achats réservés au patron, montant entier GNF positif, quantité non négative, référence produit stable facultative et provenance obligatoire.
- `validateExpenseRecord` : dépenses réservées au patron, description/catégorie/moyen de paiement, montant entier GNF positif et provenance obligatoire.
- `validateSaleCancellation` : annulation patron uniquement, vente persistée avec quantité entière et règlement financier cohérent, motif et clé d'idempotence obligatoires, refus des annulations répétées. Si des remboursements sont déjà associés à la vente, le helper bloque l'annulation simple et exige un parcours explicite de remboursement.

Pour une annulation, le résultat indique les montants/quantités à contre-passer. Il ne réalise pas ces écritures. Le backend devra effectuer en une transaction la modification du statut, la restauration éventuelle du stock, l'annulation de dette et les écritures de caisse. Les mouvements d'origine ne doivent jamais être supprimés ou réécrits.

## Tests

Le harnais JavaScript isolé a exécuté **240 assertions** avec succès. Les tests ajoutés couvrent notamment les permissions patron/vendeur, les montants invalides, les références produit, les dépenses, les motifs d'annulation, les rejouements et les ventes avec remboursements préexistants.

Ce sont des tests de fonctions pures. Aucun test Firebase Emulator, navigateur, transaction concurrente ou multi-appareils n'a été exécuté.

## Conditions avant activation

1. Associer les achats à un `productId` stable, pas au seul nom du produit.
2. Enregistrer chaque achat, entrée de stock, dépense, vente et remboursement comme opérations séparées avec auteur, organisation, magasin et horodatage serveur.
3. Calculer la caisse depuis un journal de mouvements immuable ou un agrégat transactionnel, et non par modification silencieuse d'un total.
4. Mettre les achats, la réception de stock et le mouvement de stock dans une transaction cohérente.
5. Pour annuler une vente, créer une contre-écriture ; ne jamais supprimer la vente originale. Si un paiement ou remboursement existe déjà, imposer un workflow financier distinct.
6. Écrire et exécuter les règles Firestore et les tests Emulator qui interdisent les accès vendeur aux achats, dépenses, coûts d'achat et marges.

**État :** améliorations du contrat de validation uniquement. Le modèle reste non intégré à `index.html`, les règles Firestore réelles n'ont pas été modifiées et rien n'a été publié ou fusionné dans `main`.


## Complément — intégrité des quantités d'achat et annulations (28 novembre 2026)

Le validateur d'achat refuse désormais les quantités nulles, négatives ou fractionnaires : une réception d'articles doit porter une quantité entière strictement positive. Le validateur d'annulation exige aussi une quantité entière sur la vente d'origine et vérifie la cohérence du règlement avant d'autoriser une contre-écriture. Une vente payée dont les montants encaissés/crédités ne correspondent plus au total est bloquée plutôt que de produire une annulation financière erronée.

Cinq scénarios supplémentaires vérifient les quantités d'achat nulles/fractionnaires, les quantités de vente fractionnaires et deux incohérences de règlement. Le harnais isolé passe avec **240 assertions**. Il ne réalise toujours aucune écriture de stock ou de caisse : ces contre-écritures doivent être atomiques côté serveur.


## Complément — réception partielle des achats (28 novembre 2026)

Ajout de `validatePurchaseStockReceipt` au prototype isolé. Le contrôle lie chaque réception à un achat stocké, à un produit par identifiant stable, à une organisation et à un magasin. Il cumule les réceptions antérieures, refuse les quantités fractionnaires, les doublons (ID/clé d'idempotence), les dépassements de la quantité commandée, les stocks incohérents et les réceptions par un vendeur. Il calcule la quantité reçue, le reliquat et le stock résultant sans effectuer lui-même d'écriture. Dix assertions couvrent une livraison en deux fois (12 puis 8 unités sur 20) et les refus associés. Le harnais isolé passe avec **240 assertions**.

Limite : les achats historiques sans `productId` stable ne peuvent pas utiliser ce parcours de réception de stock. En production, la lecture de l'achat, de l'historique des réceptions et du stock, l'ajout de la réception, l'incrément de stock et la mise à jour du cumul devront être atomiques dans une transaction serveur. Aucune intégration ni écriture réelle n'a été effectuée.

Le contrôle des réceptions vérifie aussi la cohérence minimale des dates et auteurs des réceptions antérieures et bloque un dépassement de la plage entière sûre lors de l'incrément du stock. Deux tests supplémentaires couvrent ces cas.


## Complément — retours clients et remise en stock (28 novembre 2026)

Ajout de `validateSaleReturn` et de l'action patron `sales:return`. Le helper vérifie le rattachement à la vente, au produit, au magasin et à l'organisation ; cumule les quantités et valeurs déjà retournées ; borne le remboursement au montant effectivement payé et la réduction de crédit au montant dû ; distingue les unités revendables des unités endommagées ; refuse les doublons, les ventes annulées, les remboursements hors allocation et les retours sur ventes ayant déjà des remboursements de dette. Les ventes à crédit sans remboursement antérieur réduisent le crédit dû au lieu de créer un paiement en espèces. Les vendeurs sont refusés par défaut. Les assertions couvrent retours partiels/finals, article endommagé, crédit client, rejets et overflow. Harnais isolé : **240 assertions**.

Limite : les ventes à crédit avec remboursements antérieurs exigent un flux de remboursement/réduction de dette dédié et restent bloquées. Le montant de retour est fourni par l'opération autorisée ; aucune politique de prorata/remise n'est inventée ici. Le helper ne modifie ni stock ni caisse : le serveur doit exécuter atomiquement retour, remboursement/réduction de dette, stock et journal d'audit.

Le dernier durcissement contrôle aussi les allocations, l'identité de l'auteur, la date et les cumuls de l'historique des retours déjà enregistrés. Trois tests couvrent un historique antérieur incohérent.


## Complément — annulation après transfert ultérieur du stock (28 novembre 2026)

Ajout de `validateSaleCancellationStock`. Lorsqu'une vente est annulée après un transfert ultérieur d'autres unités du même produit, le mouvement de restauration est rattaché au magasin d'origine de la vente, jamais automatiquement au magasin destinataire du transfert. Le helper vérifie l'organisation, le magasin, le produit, la provenance patron, l'existence d'un mouvement déjà appliqué et le risque de dépassement numérique. Cinq assertions couvrent restauration dans le magasin initial, double restauration, magasin falsifié, vendeur non autorisé et overflow. Harnais isolé : **247 assertions**.

Limite : ce helper suppose que les unités annulées reviennent physiquement au magasin de la vente. Si le retour physique se fait dans un autre magasin, il faudra enregistrer un transfert/retour de stock distinct et autorisé plutôt que de créditer arbitrairement le stock initial. L'annulation financière, la restauration de stock et le journal doivent être atomiques côté serveur.


## Audit complémentaire — historique des réceptions d'achats (28 novembre 2026)

Le validateur des réceptions partielles d'achats vérifie désormais que la date de chaque réception antérieure n'est pas postérieure à l'heure de référence de l'opération et que l'identité de son auteur correspond à un membre actuellement autorisé à enregistrer une réception d'achat dans le magasin concerné. Une date de référence invalide est refusée avant le calcul des quantités cumulées.

Deux tests de non-régression couvrent l'événement antérieur daté dans le futur et l'auteur vendeur non autorisé. Le test complet n'a pas été exécuté dans cet environnement. En production, la vérification d'appartenance actuelle doit être complétée par un historique d'audit serveur immuable : le validateur pur ne prouve pas à lui seul qu'un événement historique n'a jamais été falsifié.


## Audit complémentaire — historique des retours clients (28 novembre 2026)

Le contrôle des retours refuse désormais les événements antérieurs datés après l'heure de référence et vérifie que chaque auteur historique disposait de l'autorisation patronale `sales:return` pour le magasin concerné. L'heure de référence invalide est rejetée dès l'entrée du validateur. Trois tests de non-régression couvrent ces cas. Le validateur reste une prévalidation pure : l'historique doit provenir du stockage serveur de confiance et être vérifié dans la même transaction que le retour, le remboursement et la remise en stock.


## Audit complémentaire — cohérence annulation/stock (28 novembre 2026)

Correction d'une divergence entre les deux validateurs d'annulation : le calcul financier de la quantité à restaurer utilisait uniquement `stockProductId`, tandis que le validateur de stock acceptait aussi `productId`. Le calcul utilise maintenant la même référence de repli (`productId || stockProductId`). Le validateur de stock refuse aussi explicitement une vente déjà marquée annulée, même si aucun mouvement n'est fourni au helper. Deux tests de non-régression couvrent ces cas. Cela ne remplace pas la transaction serveur ni la recherche des mouvements existants par identifiant de vente/clé d'idempotence.



## Audit complémentaire — canal de remboursement et paiements mobiles/mixte (28 novembre 2026)

Un contrôle croisé entre le formulaire de vente de `index.html` et `validateSaleReturn` révèle un point bloquant avant toute intégration du retour client :

- L'application accepte les ventes réglées en espèces, Orange Money, Mobile Money ou en paiement mixte espèces + mobile money.
- Le contrat actuel du retour ne comporte que `cashRefundAmount` et `creditReductionAmount`. Pour toute vente de type `paid`, il impose que la totalité du retour soit comptabilisée comme remboursement en espèces.
- Il ne permet donc pas de décrire correctement un remboursement effectué par Orange Money/Mobile Money, ni de ventiler un remboursement mixte. Il pourrait produire un historique de caisse trompeur si on l'intégrait tel quel.
- Le montant remboursé reste une valeur fournie par l'opération autorisée ; aucune règle de prorata ou de remise commerciale n'est actuellement définie. Il ne faut pas inventer automatiquement un prix de retour à partir de la quantité.

**Correction de conception requise avant intégration :** chaque retour payé doit enregistrer explicitement le canal réellement utilisé pour rembourser (espèces, Orange Money, Mobile Money ou ventilation mixte), avec les montants séparés par canal et une égalité stricte entre ces montants et le total remboursé. La réduction de crédit doit rester distincte d'un remboursement encaissé. Le backend devra vérifier les plafonds cumulés, la vente d'origine et les remboursements déjà enregistrés dans une transaction. Si le commerçant rembourse par un canal différent de celui de l'encaissement initial, ce choix doit être explicite et auditable, jamais déduit silencieusement.

**État :** anomalie identifiée et documentée ; aucun changement de logique n'est fait sans contrat de remboursement explicite. Le retour client n'est pas intégré à l'application principale. Aucun test Firebase, paiement réel ou remboursement n'a été exécuté.


## Correction — plafonnement du remboursement par quantité retournée (28 novembre 2026)

Le contrôle cumulatif plafonnait déjà le remboursement à la valeur totale de la vente, mais ne reliait pas assez strictement le montant retourné à la quantité effectivement retournée. Une demande pouvait ainsi déclarer le retour d'une seule unité tout en demandant un remboursement correspondant à plusieurs unités, tant que le total de vente n'était pas dépassé.

Le précontrôle du prototype impose désormais :
- un prix unitaire de vente entier, positif et exploitable, avec une multiplication quantité × prix unitaire sans dépassement de l'entier sûr ;
- pour chaque retour historique, un montant qui ne dépasse pas la valeur unitaire maximale des quantités retournées ;
- pour le nouveau retour, le même plafond individuel et le plafond cumulé quantité × prix unitaire, en plus du plafond global de la vente et des plafonds espèces/crédit ;
- le rejet d'un historique incohérent, plutôt que son recalcul silencieux.

Trois assertions supplémentaires couvrent le retour d'une unité surévalué, un retour historique trop élevé par unité et l'incohérence quantité/montant dans l'historique.

**Limites :** ce plafond utilise le prix unitaire enregistré sur la vente. Les remises globales, taxes, prix négociés ou règles d'allocation au prorata ne sont pas définis dans le modèle actuel ; il faut les formaliser avant d'autoriser ces cas. Ce helper reste une prévalidation pure : le backend devra relire vente, retours, stock et clé d'idempotence dans une transaction atomique avant toute écriture. Aucun mouvement de stock ni remboursement réel n'a été exécuté.


## Correction — empêcher l'annulation après un retour client (28 novembre 2026)

**Risque trouvé :** le validateur d'annulation d'une vente refusait les remboursements de dettes déjà effectués, mais ne recevait pas l'historique des retours clients. Une vente partiellement retournée pouvait donc encore être annulée, et le helper d'annulation pouvait proposer de restaurer la quantité totale initialement vendue. Les unités déjà remises en stock lors du retour risquaient alors d'être comptées une seconde fois.

**Correction conservatrice :** `validateSaleCancellation` accepte désormais l'historique des retours antérieurs et refuse toute annulation lorsqu'un retour existe, avec `sale_has_returns_requires_return_reversal_workflow`. `validateSaleCancellationStock` applique le même verrou avant tout calcul de restauration. Un tableau d'historique valide est exigé.

**Règle métier retenue provisoirement :** après un retour client, l'annulation globale de la vente est bloquée jusqu'à la création d'un flux explicite d'annulation du retour et de ses effets financiers/stock. Il vaut mieux bloquer que restaurer des unités en double. Les ventes sans retour conservent leur chemin d'annulation existant.

Quatre assertions supplémentaires couvrent le blocage dans les deux helpers et le rejet d'un historique absent/invalide. Le libellé statique du harnais passe de 346 à **350 assertions** ; les tests ne sont pas déclarés exécutés.

Le backend doit toujours charger lui-même tous les retours associés à la vente, sans accepter une liste fournie par le client, puis vérifier ces données et les mouvements de stock dans une transaction atomique.


## Correction — liaison stricte entre retour client et mouvement de stock (28 novembre 2026)

Le validateur du retour calculait correctement la quantité à remettre en stock, mais le prototype ne fournissait pas encore de contrôle dédié garantissant que l'écriture du journal correspond exactement au retour concerné.

Ajout de `validateSaleReturnMovementLink` :
- si `restockQuantity > 0`, un mouvement `sale_return` est obligatoire ;
- le mouvement doit référencer l'identifiant exact du retour comme `operationId` ;
- organisation, magasin, produit et auteur doivent correspondre ;
- le delta positif doit être exactement égal à `restockQuantity` ;
- si tous les articles sont endommagés (`restockQuantity = 0`), aucun mouvement de stock n'est permis.

Sept assertions couvrent le lien exact, la quantité, le retour source, le magasin et le cas entièrement endommagé. Le libellé statique du harnais passe de 350 à **357 assertions** ; les tests ne sont pas déclarés exécutés.

Ce contrôle est un contrat de cohérence, pas une écriture transactionnelle. Le serveur doit créer le retour, le mouvement et le nouvel état du stock dans une transaction atomique, avec unicité d'idempotence. Le client ne doit pas pouvoir fournir un mouvement arbitraire ou un historique incomplet.


## Correction — liaison stricte entre annulation et mouvement de stock (28 novembre 2026)

Le helper de prévalidation d'annulation calculait la quantité à restaurer dans le magasin d'origine, mais il manquait un validateur dédié pour relier cette restauration à l'entrée exacte du journal de stock.

Ajout de `validateSaleCancellationMovementLink` :
- le mouvement doit être de type `sale_cancellation` ;
- son `operationId` doit être l'identifiant exact de l'annulation ;
- l'organisation, le magasin d'origine, le produit et l'auteur doivent correspondre à la vente et à l'annulation ;
- le delta positif doit être exactement égal à la quantité initialement vendue ;
- une vente sans produit de stock ne doit générer aucun mouvement.

Huit assertions supplémentaires couvrent l'absence de mouvement, une quantité erronée, un mauvais identifiant d'annulation, un mauvais magasin, une provenance d'auteur incohérente et le cas d'une vente sans produit de stock. Le libellé statique du harnais passe de 357 à **365 assertions** ; aucune exécution des tests n'est revendiquée.

Ce validateur ne remplace pas la transaction serveur : celle-ci doit charger la vente et l'annulation persistées, vérifier l'absence de mouvement déjà appliqué, puis enregistrer annulation, effets financiers, mouvement positif, stock et audit de manière atomique. Un transfert ultérieur ne change jamais le magasin qui reçoit la restauration : c'est toujours le magasin d'origine de la vente.


## Audit complémentaire — remboursement d'un remboursement de dette (28 novembre 2026)

Le parcours principal n'expose toujours aucune action d'annulation de vente. Dans le prototype multi-magasin, l'annulation d'une vente et le retour client restent volontairement bloqués lorsqu'un remboursement de dette est déjà lié : il manque un flux comptable explicite pour rendre l'argent au client et réconcilier la dette.

Ajout de `validateDebtPaymentReversal`, prévalidation propriétaire uniquement d'un remboursement intégral d'un remboursement de dette :
- référence exacte au paiement d'origine et au même client, dette, organisation et magasin ;
- montant rendu égal au paiement d'origine, sans remboursement partiel implicite ;
- canal de sortie explicite (Espèces, Orange Money, Mobile Money, Virement ou Autre) et motif obligatoire ;
- refus d'un second remboursement, d'un vendeur, d'une provenance incohérente ou d'une proposition périmée.

**Limites importantes :** le paiement d'origine reste immuable ; ce helper ne modifie ni le solde de dette, ni la caisse, ni la vente. Il ne rend pas encore les remboursements inversés compatibles avec l'enregistrement de nouveaux paiements : le ledger doit intégrer les événements de reversal dans une transaction serveur avant toute réouverture de la dette. Il ne permet donc pas encore l'annulation d'une vente ayant des remboursements antérieurs. Aucun parcours n'est intégré à `index.html`.

## Correction — validation des registres achats/dépenses et dates locales (28 novembre 2026)

Le code principal a été durci sur les achats et les dépenses : montant entier positif et sûr en GNF, date calendaire valide, quantité d'achat entière non négative (la quantité peut rester vide pour une dépense d'achat sans réception de stock). Lorsqu'un produit correspondant est trouvé, l'incrément du stock est refusé si la quantité actuelle ou le résultat dépasse la plage entière sûre. Les cumuls jour/mois et le KPI simplifié du tableau de bord utilisent maintenant des résumés qui contrôlent les identifiants uniques, montants, dates et quantités ; en cas d'anomalie, l'affichage indique « À vérifier » plutôt que de présenter un total erroné. L'export CSV est bloqué si les registres achats/dépenses sont incohérents.

**Anomalie de fuseau horaire corrigée :** la validation des dates utilisait `toISOString()` après avoir construit une date à minuit local. En France et dans les fuseaux positifs, cette conversion peut ramener la veille en UTC et faire rejeter une date locale valide. Les validateurs de date des dettes et des achats/dépenses comparent maintenant les composantes calendaires locales, sans conversion UTC.

Vérification effectuée : relecture du code après écriture et contrôles statiques des validations, des cumuls et du blocage d'export. Aucun test automatisé, navigateur, Firebase ou multi-appareils n'a été exécuté. Les achats restent enregistrés par libellé et non par `productId` stable dans l'application principale ; la réception partielle et le journal immuable ne sont pas encore intégrés.


## Audit complémentaire — liaison des achats et sécurisation des mouvements locaux de stock (28 novembre 2026)

L'audit du parcours principal a confirmé que les ventes retrouvaient le produit par son nom et prenaient le premier résultat, alors que les achats refusaient déjà les noms ambigus. Cette asymétrie pouvait associer une vente au mauvais produit si une sauvegarde importée contenait des doublons de noms. La vente refuse maintenant plusieurs correspondances au lieu de choisir silencieusement le premier produit.

Les achats nouvellement créés enregistrent désormais aussi le `productId` stable du produit lorsqu'une correspondance unique existe. La restauration vérifie cette référence lorsqu'elle est présente ; les anciens achats sans `productId` restent acceptés pour préserver la compatibilité historique. Le calcul du stock après vente vérifie explicitement que le stock courant et le résultat sont finis et non négatifs ; le décrément n'utilise plus de plafonnement `Math.max(0, ...)` qui aurait pu masquer une incohérence.

**Limites non résolues :** le stock est encore modifié directement dans le document local avant l'enregistrement de la base complète. Il n'existe toujours pas de journal de mouvements intégré dans `index.html`, de clé d'idempotence serveur, ni de transaction atomique liant vente/achat, mouvement et stock. Une répétition côté serveur, une synchronisation concurrente entre appareils ou deux ventes simultanées peuvent donc encore produire une perte ou une double application. La référence produit ne constitue pas à elle seule une protection contre les rejouements. Le prototype `multi-store-model.js` décrit des prévalidations, mais il n'est pas branché sur ce parcours.

Vérifications effectuées : relecture statique du code modifié et confirmation des références produit dans le chemin de restauration. Aucun test automatisé, navigateur, Firebase Emulator, transaction concurrente ou test multi-appareils n'a été exécuté. Aucun changement Firebase, Worker, fusion ou déploiement n'a été effectué.

## Correction concrète — avertissement de restauration et portée cloud (28 novembre 2026)

**Défaut corrigé dans `index.html` :** la confirmation de restauration indiquait seulement que les données de l'appareil seraient remplacées. Or `saveDB()` déclenche `krediQueueCloudSave()` ; pour un compte connecté, la base restaurée peut ensuite être envoyée comme instantané complet vers `users/{uid}/comptivaData/main`. L'ancien avertissement ne décrivait donc pas la portée réelle de l'opération et pouvait conduire à remplacer aussi des données cloud plus récentes absentes de la sauvegarde.

**Correction :** la confirmation avertit désormais explicitement qu'une restauration sous compte connecté remplacera également les données cloud de ce compte lors de la prochaine synchronisation Firebase. Elle avertit du risque de perdre les enregistrements plus récents absents du fichier et demande de créer une sauvegarde de sécurité avant de poursuivre.

**Limites :** cette correction rend le consentement plus explicite ; elle ne transforme pas la restauration en fusion, ne crée pas de version cloud immuable et ne fournit pas de retour arrière serveur après synchronisation. La synchronisation reste un instantané complet dans un document unique. Les tests navigateur, Firebase et multi-appareils ne sont pas exécutés.


## Correction — dates calendaires locales dans l'interface (28 novembre 2026)

L'audit des rapports a trouvé que le statut « En retard » et les dates initiales des formulaires (dette, vente, achat, dépense, remboursement) utilisaient `new Date().toISOString().slice(0,10)`. Cette expression produit une date UTC et peut afficher ou préremplir la veille dans les fuseaux positifs, notamment en Guinée et en France selon l'heure. Le même défaut affectait la date de rapport lorsqu'aucune date n'était encore sélectionnée.

Correction intégrée dans `index.html` : ces neuf usages fonctionnels utilisent désormais `dayKey(new Date())`, qui construit la date à partir du calendrier local. Le nom de fichier de sauvegarde conserve volontairement sa date UTC, car il ne détermine pas une date métier.

**Audit caisse / rapports :** les rapports séparent bien le chiffre d'affaires des ventes, les sommes encaissées au moment de la vente, les ventes à crédit et les remboursements reçus sur des dettes antérieures. Le total des remboursements est contrôlé à partir des dettes et paiements liés. En revanche, il n'existe toujours pas de journal de caisse complet : achats et dépenses sont des registres distincts, sans contre-écritures immuables, et le « résultat simplifié » du tableau de bord est seulement ventes moins achats moins dépenses. Il ne doit pas être interprété comme un solde de trésorerie ni comme un bénéfice comptable certifié.

**Vérification :** relecture du fichier après écriture et contrôle statique du nombre d'occurrences restantes (une seule, réservée au nom de fichier de sauvegarde). Aucun test automatisé, navigateur, Firebase Emulator, multi-appareils ou transaction financière réelle n'a été exécuté. Aucun changement Firebase, fusion ou déploiement.


## Correction critique — restauration du fichier complet et expressions de validation (28 novembre 2026)

Pendant l'audit, la réponse de lecture du connecteur GitHub pour `index.html` était tronquée à environ 147 ko alors que le fichier complet faisait environ 233 ko. Une première mise à jour avait donc réécrit une version incomplète. Cette perte a été corrigée en restaurant la source complète depuis le commit antérieur `2f0ed81a75bb16565554bcdd1c1ce913c3b955c7`, puis en réappliquant les corrections métier. Le fichier a été relu via l'URL brute de la branche et se termine de nouveau par les fermetures du script, du body et du document HTML.

**Corrections réappliquées dans la source complète :**
- Les neuf usages de date métier utilisent `dayKey(new Date())` au lieu de la date UTC ; la date UTC du nom de fichier de sauvegarde est conservée.
- Sept séquences d'échappement doubles dans les expressions de validation ont été ramenées à un échappement simple. Elles concernaient les contrôles de date du ledger des dettes, la validation des dates d'achat/dépense et le contrôle du format du numéro guinéen. Sans cette correction, les expressions régulières pouvaient chercher littéralement `\\d` au lieu de chiffres.
- Les fonctions `exportCSV` et `restoreData` sont présentes dans la source complète récupérée ; leur absence apparente provenait de la lecture tronquée et non d'une suppression à conserver.

**Contrôles effectués :** source complète relue via l'URL brute, longueur 232 866 caractères, fin HTML présente, aucune séquence `\\\\d` restante, neuf dates métier locales, une date UTC conservée pour le nom de sauvegarde, fonctions CSV/restauration retrouvées. Une tentative de compilation statique du deuxième script renvoie encore une erreur de syntaxe « Invalid or unexpected token », également reproduite sur la source antérieure avant restauration ; son emplacement exact n'est pas isolé et elle reste à corriger avant tout déploiement. Aucun test navigateur, métier, Firebase Emulator, multi-appareils ou transaction réelle n'a été exécuté.

Aucun changement Firebase, fusion ou déploiement n'a été effectué.


## Correction — cohérence des quantités d'achat et dates métier (28 novembre 2026)

- Les quantités d'achat acceptent maintenant les décimales, cohérentes avec le formulaire (pas de 0,01) et les stocks vendus au poids, au litre ou au mètre. Le validateur de rapport accepte les quantités finies positives ou nulles ; le contrôle de stock vérifie que la quantité actuelle et le résultat de l'ajout restent finis et non négatifs.
- Les achats et dépenses ne peuvent plus être saisis avec une date future.
- Une dette ne peut plus être créée à une date future ; si une échéance est indiquée, elle doit être une date valide égale ou postérieure à la création.

**Tests exécutés sur cette passe :** compilation syntaxique des deux scripts inline via le moteur JavaScript (2/2 réussis) ; tests isolés du validateur de rapport achats/dépenses (5/5 réussis : quantité fractionnaire acceptée, quantité négative refusée, montant non entier refusé, identifiants dupliqués refusés, total de dépenses calculé). Ces tests isolés ne remplacent pas un test complet du formulaire dans un navigateur ni un test Firebase.

Le journal de caisse complet, les annulations atomiques et la synchronisation multi-appareils restent non implémentés/non validés. Aucun changement Firebase, fusion ou déploiement.


## Revue complémentaire du flux réel dans index.html — 28 novembre 2026

La lecture ciblée des fonctions de rendu et de sauvegarde confirme :

- Les tableaux Ventes, Achats, Dépenses, Remboursements, Dettes et Stock ne présentent pas de commande d'annulation/suppression pour les enregistrements inspectés. Aucune fonction de suppression/annulation des ventes, achats, dépenses, remboursements ou produits n'a été trouvée dans le script principal.
- Une vente décrémente directement le stock du produit trouvé par nom et crée éventuellement une dette liée à la vente. Un achat reconnu par nom augmente directement le stock. Ces effets sont enregistrés dans le même instantané local global ; aucun journal de mouvements append-only ne permet de reconstituer indépendamment l'historique du stock.
- Les remboursements ajoutent un enregistrement de paiement, mais aucun parcours de remboursement/contre-écriture financière n'est disponible.

**Décision de correction :** ne pas ajouter un bouton « Annuler » qui supprimerait ou modifierait simplement les lignes. Une annulation isolée risquerait de laisser une dette, un remboursement ou le stock dans un état incohérent. Le prototype de validation existant n'est pas branché à l'application et ne réalise aucune transaction. La correction sûre exige d'abord un backend transactionnel et un journal immuable : événement d'annulation lié à l'opération initiale, motif, auteur, date serveur, clé d'idempotence, contre-mouvement de stock et contre-écriture de caisse/dette selon le cas.

**Écart à réconcilier dans les spécifications :** le formulaire principal autorise maintenant des quantités d'achat décimales (compatibles avec les stocks au poids/volume), tandis que des validations du prototype/document plus ancien décrivent encore des quantités entières. Ne pas réactiver ces validateurs tels quels sans décider explicitement quelles unités de stock acceptent des fractions et harmoniser schéma, tests et interface.

Aucun flux de suppression ou d'annulation n'a été ajouté dans cette passe afin de ne pas créer une fausse sécurité. Aucune donnée n'a été touchée.


## Vérification complémentaire des parcours d'annulation dans l'interface actuelle (29 novembre 2026)

- Relecture du code de l'interface réelle : les listes de ventes, achats et dépenses ne présentent pas de commande d'annulation/suppression dédiée. Aucun gestionnaire opérationnel `cancelPurchase`, `cancelExpense`, `cancelSale` ou équivalent n'a été retrouvé dans le code principal inspecté. Les fonctions de validation d'annulation présentes dans `multi-store-model.js` restent un prototype isolé : elles ne constituent pas une action disponible dans l'application.
- Conséquence : une erreur de saisie d'achat ou de dépense ne dispose pas encore d'un parcours contrôlé de correction/contre-écriture dans l'interface. Il ne faut pas supprimer directement un enregistrement ni modifier le stock manuellement pour « compenser » une opération historique.
- Décision : aucune action de suppression ou d'annulation improvisée n'a été ajoutée. Une vraie annulation doit conserver l'opération d'origine et enregistrer une contre-écriture cohérente ; pour un achat avec réception, elle doit également vérifier le stock déjà consommé ou transféré. Pour une dépense, elle doit tracer le motif et l'auteur. Ces opérations doivent être atomiques côté serveur avant d'être activées.
- Contrôles complémentaires : relecture des gestionnaires de rendu des tables et des fonctions d'enregistrement dans `index.html`. La sauvegarde locale est effectuée après validation du formulaire ; cela ne protège pas contre deux soumissions rapprochées ni contre les conflits de synchronisation entre appareils.
- Limites : audit statique uniquement. Aucun clic réel dans le navigateur, test de double soumission, test de restauration de stock, test concurrent ou test Firebase n'a été effectué. Aucun code métier ni donnée commerçant n'a été modifié dans cette étape.


## Correction — référence produit unique avant réception d'un achat (30 novembre 2026)

Le flux d'achat associait un achat à un produit trouvé par son nom, puis augmentait directement sa quantité. Il ne vérifiait pas que le produit possédait un identifiant non vide et unique. Une fiche produit corrompue ou un identifiant dupliqué pouvait donc recevoir du stock sans rattachement fiable dans l'historique de l'achat.

Correction appliquée dans `index.html` : lorsqu'un achat correspond à un produit existant, le formulaire exige maintenant un `productId` chaîne non vide présent sur une seule fiche produit. Sinon, l'achat est interrompu avant l'ajout de l'achat et avant toute modification de quantité. Les achats génériques qui ne correspondent à aucun produit restent possibles et ne modifient pas le stock.

**Tests ciblés :** 4 scénarios réussis (produit valide et unique, identifiant absent bloqué, identifiant dupliqué bloqué, achat générique inchangé). Les 2 scripts inline compilent ; le harnais multi-magasins passe toujours avec 668 assertions. Ces contrôles sont exécutés dans un environnement JavaScript isolé, pas dans un navigateur ni avec Firebase Emulator.

Cette correction ne crée toujours pas de journal immuable des réceptions, de clé d'idempotence serveur ou de transaction Firestore. Les achats multi-appareils et les annulations restent bloqués par les limites déjà documentées. Aucune fusion ni publication.
