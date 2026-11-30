# COMPTIVA — Audit de cohérence ventes, caisse et remboursements

Date : 28 novembre 2026  
Branche : `comptiva/monthly-stability-audit`

## Constat sur l'application principale

La revue du code actuel de `index.html` confirme plusieurs limites à traiter avant l'ouverture des comptes vendeurs :

- Une vente à crédit crée une vente et une dette dans la même sauvegarde locale, mais ces deux enregistrements sont ensuite synchronisés comme un instantané global. Il n'y a pas de transaction multi-documents Firestore.
- Les remboursements partiels sont contrôlés par calcul local (`paidFor`) puis ajoutés à `db.payments`. Deux appareils peuvent donc vérifier le même solde restant avant d'enregistrer des paiements concurrents.
- Les opérations de vente et de remboursement ne possèdent pas de clé d'idempotence durable dédiée. Une reprise après une coupure réseau peut donc être difficile à distinguer d'une nouvelle opération.
- Le schéma actuel n'impose pas de provenance normalisée `organizationId`, `storeId`, `createdBy` et horodatage serveur pour ces opérations.
- Les données financières et le stock sont synchronisés dans le document global `users/{uid}/comptivaData/main`. Ce modèle ne convient pas à plusieurs vendeurs qui écrivent simultanément.

Ces constats proviennent de la lecture du code de la branche. Aucun test multi-appareils n'a été exécuté.

## Contrôles ajoutés au prototype isolé

Deux fonctions pures ont été ajoutées :

- `validateSaleSettlement(sale)` vérifie que le total correspond exactement à la somme encaissée et du crédit, que les ventes crédit ont un client et que le paiement mixte se réconcilie avec le montant encaissé. Les montants sont traités comme des entiers GNF sûrs.
- `validateDebtPayment(...)` vérifie le rattachement paiement/dette/client/organisation/magasin, l'identité de l'acteur, la clé d'idempotence, l'unicité des IDs de paiements historiques, l'absence de dépassement du solde et la fraîcheur de la proposition.

Les contrôles s'ajoutent aux validations de rôles, invitations, transferts et décrément de stock déjà présentes.

## Tests

Le décompte de 109 assertions correspond à l'étape initiale de cet audit. Le harnais consolidé du prototype multi-magasins exécute maintenant **178 assertions** avec succès, dont les contrôles financiers et d'accès vendeur. Les nouveaux cas couvrent ventes réglées, ventes à crédit, paiement mixte, incohérence de totaux, dépassement de solde, rejeu de paiement, mauvais client/magasin, auteur falsifié, historique de paiement corrompu et horodatage trop ancien.

Il s'agit de tests de fonctions pures. Ce ne sont ni des tests Firebase Emulator, ni des tests de transaction concurrente, ni des tests navigateur.

## Transaction serveur obligatoire

Un remboursement doit être appliqué dans une transaction de confiance :

1. Authentifier l'acteur et vérifier son appartenance active et son accès au magasin.
2. Lire la dette depuis Firestore, pas depuis les valeurs envoyées par le navigateur.
3. Lire le document d'idempotence du remboursement.
4. Lire l'historique ou un solde agrégé maintenu de façon transactionnelle.
5. Refuser un rejeu, une référence incohérente ou un montant supérieur au solde.
6. Créer le remboursement et mettre à jour le solde/la dette dans la même transaction.
7. Utiliser une clé d'idempotence stable réutilisée lors des reprises réseau.
8. Conserver un mouvement financier immuable avec auteur, magasin, montant, moyen de paiement et horodatage serveur.

Pour une vente à crédit, la création de la vente, de la dette, du mouvement de stock et de l'écriture de caisse éventuelle doit également être atomique. Les règles Firestore doivent interdire les écritures client directes qui contournent ces opérations de confiance.

## Décision et limites

Ne pas activer les vendeurs multi-appareils tant que le backend transactionnel, les règles Firestore et les tests Emulator/multi-client ne sont pas terminés. Les helpers ne sont pas branchés à `index.html` et ne protègent pas les données réelles.

Aucune donnée utilisateur, règle Firebase, branche `main` ou publication n'a été modifiée pendant cet audit.


## Complément — projections vendeur des opérations financières

Le prototype ajoute des projections par liste blanche pour les ventes, dettes et remboursements. Elles exposent uniquement les données nécessaires aux opérations du magasin (montants encaissés, solde de dette, moyen de paiement, rattachements et provenance minimale) et excluent les coûts, marges, bénéfices et notes internes. Un validateur récursif rejette aussi les champs financiers sensibles dans les structures imbriquées.

Cette protection reste une spécification côté modèle. Les documents lus par les vendeurs devront être physiquement dépourvus de ces champs dans Firestore ; aucune règle ne peut masquer quelques champs d'un document déjà lisible. Le harnais consolidé exécuté après ces ajouts rapporte **185 assertions réussies** ; il ne remplace pas les tests de règles, transactions et accès multi-comptes dans Firebase Emulator.


## Complément — ventilation des contre-écritures d'annulation (28 novembre 2026)

Le validateur d'annulation renvoie maintenant, en plus du montant total encaissé à contre-passer, le moyen de paiement d'origine. Pour une vente en paiement mixte, il restitue séparément les parts espèces et mobile, validées par `validateSaleSettlement`. Le montant de dette à contre-passer est désormais strictement le `creditAmount` validé, sans valeur de repli implicite. Cinq assertions supplémentaires couvrent la conservation de la ventilation mixte. Cela ne réalise pas les remboursements : la contre-écriture et le mouvement de caisse doivent encore être créés atomiquement par un backend de confiance, sans modifier l'historique original.


## Complément — intégrité de l'historique des remboursements de dette (28 novembre 2026)

Le contrôle des remboursements vérifie maintenant chaque mouvement historique : auteur obligatoire, date valide et non future, auteur toujours autorisé sur le magasin concerné, et absence de marqueur de contre-passation non réconcilié. Un historique contenant un remboursement marqué comme annulé/contre-passé est bloqué plutôt que de risquer de calculer le solde en comptant ou en ignorant ce mouvement de façon ambiguë. Quatre assertions supplémentaires couvrent auteur non autorisé, date future, absence d'auteur et mouvement contre-passé. Une procédure dédiée de contre-passation avec écritures immuables et transaction serveur reste à construire ; cette validation ne réalise pas de remboursement inverse.

## Complément — fiabilité des remboursements dans les rapports (28 novembre 2026)

Le calcul des remboursements du jour ne doit pas additionner aveuglément les lignes de paiement. La fonction `paymentLedgerSummary(dateFilter)` vérifie maintenant que chaque remboursement possède un identifiant unique, référence exactement une dette existante et appartient à un historique de dette cohérent avant de produire un total. En cas de ligne orpheline, de doublon ou d'historique invalide, le total des remboursements du rapport devient « — » au lieu d'un montant potentiellement faux. Le total des dettes dans le rapport affiche également « À vérifier » si au moins un registre de dette est invalide.

Cette correction est locale à l'affichage du rapport. Elle ne modifie ni les enregistrements ni le mécanisme de synchronisation. Les contre-passations de remboursements ne sont toujours pas intégrées aux calculs de soldes, et les transactions multi-appareils restent à construire. Aucun test navigateur ou Firebase n'a été exécuté pour cette modification.

## Complément — export CSV des remboursements (28 novembre 2026)

L'export CSV inclut maintenant une ligne distincte pour chaque remboursement, avec le client, le montant, le moyen de paiement et la date. Avant de générer le fichier, l'application contrôle les registres de dette et l'ensemble des remboursements ; si une dette est incohérente, si un remboursement est orphelin ou si l'historique présente un doublon, l'export est interrompu avec un message explicite plutôt que de produire un relevé financier incomplet ou trompeur. Les remboursements restent des lignes d'événements séparées des ventes : ils ne sont pas ajoutés au chiffre d'affaires des ventes.

Vérification effectuée : relecture du code GitHub après écriture et contrôle statique de la présence des gardes et des lignes de remboursement. Aucun export réel dans un navigateur, test automatisé, test Firebase ou test multi-appareils n'a été exécuté.


## Complément — chronologie des retours de vente (28 novembre 2026)

Le validateur de retour exige désormais une date de création valide pour la vente d'origine et refuse tout retour, nouveau ou historique, horodaté avant cette vente. Deux assertions de régression couvrent le retour courant antidaté et un retour historique antérieur à la vente. Cela évite de valider un remboursement/retour impossible dans l'ordre des événements. Le contrôle reste un pré-contrôle pur : la date de vente et les retours doivent être relus depuis le stockage fiable, et la transaction serveur doit imposer les mêmes invariants.


## Complément — chronologie des annulations de vente (28 novembre 2026)

Le pré-validateur d'annulation exige maintenant une date valide pour la vente source et l'annulation. Il refuse une annulation antérieure à la vente, future, ou située à plus de cinq minutes de l'heure de validation fournie. Trois assertions de régression couvrent ces cas (annulation antidatée, future, vente source à date invalide). L'heure de référence doit être fournie par le serveur de confiance en production ; cette fonction reste un pré-contrôle et ne remplace pas une transaction atomique.


## Complément — chronologie du mouvement de stock d'une annulation (28 novembre 2026)

Le validateur du lien annulation/mouvement exige désormais des dates valides pour la vente source et l'annulation, refuse une annulation antérieure à la vente ou future, et impose que le mouvement de restauration soit daté après l'annulation et pas dans le futur. Trois assertions de régression couvrent ces incohérences. Cette validation reste préliminaire : le serveur doit utiliser une horloge fiable et écrire annulation, caisse/dette et stock dans une transaction atomique avec clé d'idempotence unique.


## Complément — remboursement d'un paiement de dette incohérent (28 novembre 2026)

Le validateur d'annulation d'un remboursement de dette refuse désormais un paiement historique individuel dont le montant dépasse le montant initial de la dette. Sans ce contrôle, une donnée historique corrompue pourrait autoriser le remboursement d'une somme supérieure à la dette d'origine. Une assertion de régression couvre ce cas. Le contrôle doit être complété en production par la lecture transactionnelle du paiement, de la dette et de son état de remboursement.


## Complément — ordre chronologique des remboursements (28 novembre 2026)

Le prévalidateur refuse désormais un nouveau remboursement dont l'horodatage précède celui d'un remboursement déjà enregistré sur la même dette. L'horodatage du nouveau paiement est contrôlé avant le calcul du solde ; l'historique doit être antérieur ou égal à ce paiement. Une assertion de régression couvre le cas antidaté. En production, la lecture de l'historique et l'écriture doivent rester atomiques côté serveur afin d'empêcher deux appareils d'enregistrer simultanément des paiements concurrents.

## Correction du 28 novembre — ordre de validation des remboursements

La relecture du validateur `validateDebtPayment` a révélé que la comparaison chronologique avec les paiements historiques utilisait `createdMs` avant sa déclaration. Avec un historique non vide, le helper pouvait lever une `ReferenceError` au lieu de retourner un résultat de validation.

Correction enregistrée sur la branche d'audit : l'horodatage proposé et l'heure de référence sont maintenant analysés et validés avant le parcours de l'historique. Le contrôle chronologique compare ensuite chaque paiement antérieur à cet horodatage déjà validé. Le test existant du remboursement partiel avec un paiement historique couvre le chemin qui déclenchait cette erreur, et le cas d'antidatage reste présent.

**Statut :** correction enregistrée dans le helper isolé ; test présent mais non exécuté dans cet environnement. Aucun changement dans `index.html`, aucun branchement au flux de production, aucune transaction Firestore et aucun déploiement. La transaction serveur reste indispensable pour prévenir les paiements concurrents et garantir l'écriture atomique du paiement, du solde et du mouvement de caisse.

## Intégration ciblée dans l'application — 28 novembre 2026

Une correction limitée a été intégrée directement au flux de saisie de `index.html` :

- Une nouvelle dette doit maintenant avoir un montant GNF entier sûr et positif ; les décimales et valeurs hors plage sont refusées avant l'enregistrement.
- La date de création et, si renseignée, la date d'échéance doivent être des dates calendaires valides.
- Un remboursement doit avoir une date calendaire valide avant son ajout à l'historique ; une date invalide est refusée avant la sauvegarde et l'actualisation de la caisse.

Cette intégration utilise le schéma historique réel de l'application (`date`, `debtId`, sans les métadonnées organisation/magasin/auteur du prototype). Elle ne branche donc pas artificiellement `validateDebtPayment` ni `validateDebtPaymentReversal` sur des données incompatibles.

**Non intégré / encore bloquant :** clés d'idempotence durables, auteur et provenance magasin, workflow d'annulation/remboursement, mise à jour atomique dette + paiement + caisse, et protection contre deux appareils qui enregistrent en même temps. Le modèle Firestore actuel reste un document global par UID. Les tests navigateur, multi-appareils et Firebase Emulator ne sont pas exécutés.


## Intégration dans le flux réel — chronologie des remboursements (28 novembre 2026)

Le flux de saisie des remboursements dans `index.html` vérifie maintenant également que :
- la date de la dette source est valide et ne vient pas après le remboursement ;
- le remboursement n'est pas daté dans le futur ;
- un nouveau remboursement n'est pas antidaté avant le remboursement le plus récent déjà enregistré pour cette dette.

Cette garde est intégrée au formulaire réellement utilisé par l'application et s'ajoute aux contrôles de montant, de solde et de date déjà présents. Elle ne constitue pas une protection contre les écritures concurrentes : l'application conserve un stockage local et une synchronisation de document global par UID. Les paiements simultanés sur plusieurs appareils nécessitent encore une transaction serveur avec clé d'idempotence. Vérification effectuée : relecture du code GitHub après écriture. Aucun test automatisé, navigateur ou Firebase Emulator n'a été exécuté.


## Intégration dans le flux réel — validation des ventes et encaissements (28 novembre 2026)

Le formulaire de vente de `index.html` vérifie maintenant que le total calculé est un entier sûr en GNF, que la date de vente est une date calendaire valide et non future, et que les deux composantes d'un paiement mixte (espèces et mobile money) sont des montants entiers sûrs. Les contrôles existants imposent ensuite que leur somme corresponde exactement au total de la vente.

Cette correction bloque des montants ou dates incohérents avant la décrémentation du stock et l'ajout de la vente. Elle ne crée pas de journal de caisse complet et ne résout pas les écritures concurrentes entre appareils. Vérification effectuée : relecture du code GitHub après écriture. Aucun test automatisé, navigateur ou Firebase Emulator n'a été exécuté.


## Revue complémentaire — opérations annulables et rapprochement — 28 novembre 2026

Dans le script principal index.html, les listes des ventes, achats, dépenses, remboursements, dettes et produits affichent les opérations ou les reçus, mais ne proposent pas de commande de suppression/annulation dans les fonctions de rendu inspectées. Les ventes et remboursements sont ajoutés au tableau local, puis le document global est resynchronisé ; il n'existe pas de journal financier append-only ni de transaction serveur assurant la contre-passation.

Ne pas confondre l'existence de helpers de validation dans multi-store-model.js avec une fonction de production : ils calculent des décisions, mais n'écrivent ni contre-écriture ni remboursement. Un flux d'annulation devra préserver l'opération d'origine et enregistrer une nouvelle opération inverse, avec contrôle d'idempotence et rapprochement des moyens de paiement. Les remboursements déjà partiellement effectués doivent être traités par un parcours explicite, jamais par simple suppression de la vente ou de la dette.

Aucun correctif de suppression superficiel n'a été introduit. Les contre-écritures restent bloquées jusqu'à la disponibilité d'un backend transactionnel et des tests de concurrence.


## Correction — validation des reçus de remboursement (29 novembre 2026)

La fonction `paymentReceiptDetails` contrôlait seulement le format textuel `AAAA-MM-JJ` des dates de l'historique. Une date impossible mais conforme à cette expression pouvait donc être acceptée pour produire un reçu. Le contrôle utilise maintenant `debtLedger(debt)`, qui valide les dates calendaires réelles, les identifiants de paiements uniques, les montants GNF sûrs et l'absence de dépassement de la dette. Le total utilisé sur le reçu provient du résultat validé du registre plutôt que d'une somme recalculée séparément.

Vérification effectuée : relecture du fichier après écriture, confirmation de l'appel à `debtLedger`, du blocage si le registre est invalide et de l'utilisation de son total. Aucun test navigateur, impression réelle, test automatisé dédié ou test Firebase n'a été exécuté. Cette correction fiabilise le contrôle préalable du reçu, mais ne constitue pas un journal financier transactionnel ni une protection contre les écritures concurrentes.


## Validation des agrégats de ventes (29 novembre 2026)

Les totaux du tableau de bord et des rapports utilisaient auparavant une addition directe de `sale.total`, sans vérifier que chaque vente portait un montant GNF entier sûr, que les montants encaissé/crédit étaient cohérents avec le total, que la date était calendairement valide, ni que les identifiants étaient uniques dans la période agrégée. Une donnée altérée pouvait donc fausser un chiffre d'affaires ou provoquer un total non fiable.

La fonction `saleAmountsValid` vérifie maintenant les montants totaux, encaissés et à crédit, leurs limites d'entiers sûrs et leur cohérence. `sumSales` refuse un agrégat contenant une vente invalide, une date impossible, un identifiant manquant/dupliqué ou un dépassement de somme. `paidOfSale` et `creditOfSale` renvoient également une valeur non exploitable lorsqu'une vente est incohérente, afin que les statistiques concernées ne présentent pas un montant calculé comme fiable. Les anciens enregistrements sans champs `paidAmount`/`creditAmount` conservent leurs valeurs par défaut historiques.

Vérifications effectuées : relecture du code après écriture et 8 cas ciblés exécutés dans un environnement JavaScript isolé (vente payée, paiement mixte, crédit, ancien format, ventilation incohérente, date impossible, montant hors limite sûre et identifiant dupliqué) ; 8/8 réussis. Ces essais ciblés ne sont pas un test navigateur, Firebase, multi-appareil ni un test complet de l'application. Aucun déploiement ni fusion n'a été effectué.


## Validation des périodes de rapports de ventes (29 novembre 2026)

- Défaut repéré : les filtres jour/semaine/mois excluaient silencieusement les ventes dont la date était invalide avant que `sumSales` puisse les contrôler. Deux ventes portant le même identifiant mais placées dans des périodes différentes pouvaient également échapper au contrôle local de chaque période.
- Correction minimale dans `index.html` : ajout de `salesPeriodSummary`, qui valide l'ensemble du registre des ventes avant de calculer une période : tableau présent, identifiants non vides et uniques dans tout le registre, dates calendaires réelles, montants GNF entiers sûrs et cohérence encaissé/crédit. Les rapports jour, semaine et mois affichent désormais « À vérifier » si le registre contient une anomalie, au lieu de présenter des totaux partiels comme fiables. La date sélectionnée est également contrôlée avant les calculs.
- Tests ciblés isolés : 7/7 cas réussis (vente payée, paiement par plusieurs moyens entièrement encaissé, vente à crédit, date impossible hors période, identifiant dupliqué entre périodes, ventilation encaissé/crédit incohérente, montant hors limite entière sûre).
- Relecture GitHub après écriture : fichier complet (235 980 caractères), terminaison `</html>`, fonction et branchement dans `renderReports` confirmés. Les deux scripts JavaScript inline compilent dans le contrôle syntaxique isolé.
- Limites : ces tests isolés ne sont pas un test navigateur, ni un test Firebase Emulator/Firestore réel, ni un test multi-appareils. Aucun scénario d'impression ou de synchronisation réelle n'a été exécuté. La correction ne résout pas les risques architecturaux de concurrence et de synchronisation déjà consignés.


## Validation des agrégats du tableau de bord (29 novembre 2026)

- Défaut repéré : le tableau de bord filtrait d'abord les ventes par date puis additionnait la période filtrée. Une vente mal datée ou un identifiant dupliqué situé hors de la période affichée pouvait donc être ignoré sans avertissement. Les agrégats de dettes pouvaient aussi dépasser la limite entière sûre après addition de plusieurs soldes pourtant valides individuellement.
- Correction minimale dans `index.html` : les indicateurs jour/semaine/mois du tableau de bord utilisent désormais `salesPeriodSummary`, qui contrôle le registre complet des ventes avant de retourner les totaux, les encaissements et le crédit. Les indicateurs affichent « À vérifier » si le registre est incohérent. Le total des dettes ouvertes est désormais additionné avec contrôle de dépassement ; en cas d'anomalie de dette, les KPI concernés ne présentent plus un total partiel comme fiable. Le résultat simplifié mensuel est affiché uniquement si les ventes, achats, dépenses et le résultat final sont sûrs.
- Les agrégats achats/dépenses utilisent le validateur existant `purchaseExpenseSummary`, qui vérifie le registre complet, les dates calendaires, les identifiants uniques, les montants GNF entiers sûrs et, pour les achats, les quantités finies non négatives.
- Tests ciblés isolés : 6/6 cas réussis (ventes quotidiennes payées/crédit, anomalie de date hors période, identifiant dupliqué entre mois, registre d'achats avec date impossible, dépenses avec identifiant dupliqué, total mensuel valide).
- Relecture du code après écriture : fichier complet et deux scripts JavaScript inline syntaxiquement valides.
- Limites : tests isolés uniquement ; aucun test navigateur, Firebase Emulator/Firestore réel ou multi-appareils n'a été exécuté. Les chiffres « résultat simplifié » restent une soustraction ventes - achats - dépenses, et ne constituent ni un solde de caisse ni un bénéfice comptable certifié.


## Coût d'achat historique et marge par vente — point bloquant métier (29 novembre 2026)

- Constat confirmé dans `index.html` : la fiche produit contient un champ `purchasePrice`, mais l'enregistrement d'un nouvel achat augmente la quantité du stock sans mettre à jour un coût unitaire historique ou moyen. L'enregistrement d'une vente conserve le prix de vente et la quantité, mais ne fige pas le coût d'achat des unités sorties.
- Conséquence : lorsque le prix fournisseur varie, les données actuelles ne permettent pas de reconstituer de façon fiable le coût des marchandises vendues ni la marge historique de chaque vente. Le champ `purchasePrice` du produit ne suffit pas à lui seul à établir cette marge.
- Décision de sécurité : aucune modification automatique du prix d'achat du produit ni calcul de marge n'a été ajoutée. Il faut d'abord définir une règle métier explicite (par exemple coût moyen pondéré ou FIFO) et préciser le traitement des stocks déjà présents, des achats sans quantité et des retours. Choisir arbitrairement une méthode pourrait fausser les marges et les données historiques.
- Contrôles effectués : lecture du flux `saveForm` pour les ventes et achats, du modèle produit et du calcul financier simplifié. Le calcul du tableau de bord reste explicitement une estimation « ventes - achats - dépenses », et non un bénéfice comptable.
- Limites : audit statique du code uniquement pour ce constat ; aucun test navigateur, aucune simulation de variation de prix fournisseur en base réelle, aucun test Firebase ou multi-appareils n'a été effectué. Aucun changement de données commerçant n'a été réalisé.


## Contrôle complémentaire — contre-passations absentes du registre actif (30 novembre 2026)

La relecture de `index.html` confirme que le registre marchand actif ne contient pas de collection dédiée aux contre-passations de remboursements, ni de références `reversalId` / `reversedAt` sur les paiements. `debtLedger()` additionne toutes les lignes de `db.payments` et `paymentLedgerSummary()` reprend ces montants pour les rapports. En l'état, une contre-passation enregistrée hors de ce schéma ne peut donc pas être rapprochée du paiement d'origine dans le solde de dette et les rapports ; si une ligne de paiement est simplement conservée après remboursement inverse, le calcul continue à la compter comme encaissée.

**Risque confirmé :** les soldes de dettes et les totaux de remboursements peuvent être inexacts après une contre-passation. Le prototype isolé sait valider un événement de contre-passation, mais ce mécanisme n'est pas branché à l'application principale.

**Correction de production requise :** introduire un registre append-only de contre-passations lié au paiement d'origine, avec identifiant et clé d'idempotence uniques, auteur, motif, date serveur et moyen de remboursement ; recalculer les soldes et rapports à partir des événements nets (paiements valides moins contre-passations valides), puis effectuer paiement, contre-passation et solde dans une transaction serveur. Les anciennes lignes ne doivent pas être supprimées ni réécrites.

**Vérification :** lecture statique de `index.html` à la révision `7b5d8610c438f9c0071022faad95f1dd13c31618` ; aucun test navigateur, Firebase ou multi-appareils exécuté. Aucun code marchand, donnée utilisateur, règle Firebase ou déploiement n'a été modifié dans ce contrôle.


## Contrôle complémentaire — enregistrement d'un remboursement dans l'interface active (30 novembre 2026)

La relecture du gestionnaire de formulaire dans `index.html` confirme que le flux actif de remboursement :

- calcule le solde à partir de `debtLedger()` dans le navigateur ;
- vérifie le montant, la date, l'ordre chronologique et le plafond du solde ;
- ajoute ensuite une ligne `{id, debtId, amount, date, method}` à `db.payments` ;
- appelle `saveDB()` pour sauvegarder le registre local puis la synchronisation existante.

La ligne créée ne porte pas de clé d'idempotence durable, d'identité d'auteur, d'organisation/magasin explicite ni d'horodatage serveur. Le contrôle de doublon de soumission sur un formulaire ou le calcul local du solde ne peut pas empêcher deux sessions/appareils de créer simultanément deux remboursements concurrents sur le même solde. Cette limite est cohérente avec le risque de remplacement d'instantané déjà identifié : elle ne peut pas être corrigée de façon sûre en ajoutant seulement une vérification JavaScript.

**Correction requise avant multi-appareils :** déplacer l'écriture derrière une fonction serveur authentifiée ; générer/réutiliser une clé d'idempotence stable par intention de remboursement ; relire dette et paiements dans une transaction ; vérifier l'accès au magasin et le solde net ; écrire paiement, solde/projection et journal immuable ensemble ; refuser les écritures client directes qui contournent ce chemin. Le client ne doit afficher « remboursement enregistré » qu'après confirmation serveur, avec un état distinct pour les opérations en attente hors ligne.

**Vérification :** lecture statique du gestionnaire `currentForm === 'payment'` et du rendu `renderPayments()` dans `index.html`. Aucun changement de code d'interface n'a été tenté : sans contrat serveur et règles Firestore actifs, une modification locale pourrait donner une fausse garantie ou casser les remboursements existants. Aucun test Firebase Emulator, navigateur ou multi-appareils n'a été exécuté.


## Correction d'interface — confirmation locale distincte de la synchronisation (30 novembre 2026)

Le formulaire de remboursement affichait auparavant « Remboursement enregistré » avant même l'appel à `saveDB()`. Or `saveDB()` confirme uniquement l'écriture locale dans `localStorage` ; la synchronisation Firebase est ensuite mise en file et peut rester en attente (hors ligne, SDK indisponible ou connexion serveur non prête). Le message pouvait donc être interprété comme une confirmation cloud alors qu'aucune confirmation serveur n'avait encore été reçue.

**Correction sur la branche d'audit :** le message de succès prématuré a été supprimé. Après réussite de la sauvegarde locale, l'interface indique désormais « Remboursement enregistré sur cet appareil. Vérifiez l’état de synchronisation. » Le statut cloud existant reste responsable d'indiquer si la synchronisation est réussie, en attente ou en échec.

**Limite maintenue :** ce changement clarifie l'état présenté à l'utilisateur ; il ne rend pas le remboursement transactionnel côté serveur, ne protège pas contre deux appareils concurrents et ne transforme pas une sauvegarde locale en confirmation Firestore. Aucun test navigateur ou Firebase Emulator n'a été exécuté.


## Contrôle complémentaire — cohérence arithmétique des ventes (30 novembre 2026)

La saisie active calcule le total d'une vente avec `Math.round(qty*price)` avant de créer l'enregistrement. En revanche, le validateur utilisé par les rapports (`saleAmountsValid`) contrôle actuellement que le total est un entier positif et que `encaissé + crédit = total`, mais ne vérifie pas que `quantité × prix unitaire` correspond au total conservé. Un enregistrement local ou distant altéré peut donc rester accepté par les agrégats si son total et sa ventilation encaissé/crédit restent cohérents entre eux, même si le détail quantité/prix ne l'est pas.

**Risque :** les chiffres d'affaires et les détails de vente peuvent être arithmétiquement contradictoires. Il faut définir le traitement des ventes historiques avant d'ajouter un contrôle bloquant (tolérance d'arrondi, anciens enregistrements incomplets et éventuels ajustements manuels). Aucun changement métier n'a été appliqué à l'aveugle.

**Suite de correction :** ajouter une validation compatible avec les données historiques et des tests couvrant quantité décimale, arrondi GNF, prix unitaire invalide et total falsifié ; puis contrôler les données existantes sur une copie avant activation.

**Vérification réellement effectuée :** relecture du calcul à la création de vente et du validateur de reporting dans `index.html`. Aucun jeu de données commerçant n'a été modifié ; aucun test navigateur ou Firebase n'a été exécuté pour ce point.


## Correction — contrôle du total par quantité et prix unitaire (30 novembre 2026)

**Correction appliquée sur la branche d'audit :** `saleAmountsValid` vérifie maintenant, pour les ventes qui contiennent ces deux champs, que la quantité est positive et valide, que le prix unitaire est un entier GNF positif et sûr, et que `Math.round(quantité × prix unitaire)` correspond exactement au total conservé. Un enregistrement qui ne contient qu'un seul des deux champs est rejeté.

**Compatibilité historique :** les ventes anciennes qui ne contiennent ni quantité ni prix unitaire restent évaluables avec les contrôles financiers déjà présents ; elles ne sont pas déclarées arithmétiquement vérifiées. Cette exception évite de bloquer à l'aveugle des archives incomplètes. Les nouvelles ventes, qui enregistrent ces deux champs, passent le contrôle renforcé.

**Tests ciblés exécutés sur la fonction extraite de l'interface :** vente normale, quantité fractionnaire, arrondi GNF, total falsifié, quantité falsifiée, prix unitaire manquant, ancien enregistrement sans les deux champs et prix nul. Les 8 cas ont donné le résultat attendu.

**Limite :** ce contrôle protège les validations et agrégats côté interface ; il ne remplace pas une validation serveur Firestore, une transaction multi-appareils ou une règle de sécurité active.


## Contrôle complémentaire — cohérence client du reçu de vente à crédit (30 novembre 2026)

Le calcul du reçu suit les dettes liées à une vente via `saleId`, mais ne vérifiait pas que le `clientId` de chaque dette liée correspondait au client de la vente. Une donnée incohérente pouvait donc faire apparaître sur le reçu d'une vente le solde d'une dette attribuée à un autre client.

**Correction appliquée dans `index.html` :** lorsqu'une vente possède des dettes liées, le calcul du reçu exige désormais un `clientId` sur la vente et une correspondance exacte avec le `clientId` de chaque dette liée. En cas d'écart, le reçu signale les montants comme non vérifiés au lieu d'afficher un solde potentiellement attribué au mauvais client. Les ventes sans dette liée conservent leur traitement antérieur.

**Tests ciblés exécutés sur la fonction active :** dette du même client (acceptée), client différent (refusé), vente sans dette liée (acceptée), remboursement supérieur à la dette (refusé) — 4/4 réussis. Cette vérification ne remplace pas une validation serveur Firestore.


## Correction — un reçu ne confirme plus un crédit sans dette liée (30 novembre 2026)

Le calcul du reçu considérait comme vérifié le solde d'une vente à crédit même lorsqu'aucune dette liée à cette vente n'existait dans le registre. Le reçu pouvait donc afficher le montant du crédit comme restant dû alors qu'aucune créance correspondante n'était enregistrée.

Le calcul distingue maintenant deux cas :
- vente entièrement payée, sans dette liée : reçu vérifié avec un solde nul ;
- vente comportant un montant à crédit, sans dette liée : reçu non vérifié, solde affiché comme indisponible jusqu'à rapprochement du registre.

La vérification reste un contrôle local du reçu. Elle ne répare pas les données historiques et ne remplace pas une transaction serveur ni un journal financier immuable. Les tests ciblés de la fonction sont exécutés séparément du harnais du modèle.


## Correction — validation globale des références de remboursement (30 novembre 2026)

**Défaut confirmé :** `debtLedger(debt)` ne parcourait auparavant que les paiements dont `debtId` correspondait déjà à la dette affichée. Une ligne mal formée sans `debtId`, un paiement orphelin ou une référence de dette ambiguë pouvait donc être ignoré lors de l'affichage du solde d'une autre dette. Le rapport global des remboursements contrôlait ces anomalies, mais les vues de solde individuelles n'appliquaient pas toutes ce contrôle global.

**Correction appliquée dans `index.html` sur la branche d'audit :** avant de calculer un solde, `debtLedger` valide maintenant la structure de chaque ligne de paiement, l'existence et l'unicité de chaque identifiant de paiement, la présence de `debtId` et le rattachement à exactement une dette existante. Si le registre global contient une ligne mal formée, un doublon ou une référence orpheline/ambiguë, le solde est marqué « À vérifier » au lieu d'ignorer silencieusement l'anomalie.

**Tests ciblés sur la fonction extraite du fichier actif :** registre valide accepté ; paiement sans dette refusé ; référence orpheline refusée ; identifiant de paiement dupliqué entre dettes refusé ; identifiant de dette ambigu refusé. Résultat : **5/5 réussis**.

**Limites :** contrôle côté interface uniquement. Il ne rend pas les remboursements atomiques entre appareils, ne remplace pas un backend transactionnel ni les règles Firestore, et ne constitue pas un test Firebase Emulator ou un test navigateur. Aucun enregistrement marchand n'a été modifié et aucun déploiement n'a été effectué.
