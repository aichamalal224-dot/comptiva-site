# COMPTIVA — Audit des historiques, permissions et corrections de stock

Date : 28 novembre 2026  
Branche : `comptiva/monthly-stability-audit`

## 1. Constat sur l'application actuelle

Lecture de `index.html` sur la branche :

- La vente diminue directement `stockProduct.quantity` dans le tableau local.
- L'achat augmente directement la quantité du produit retrouvé par son nom.
- La création de dépense ajoute une ligne à `db.expenses`.
- Les lignes affichées dans ventes, achats, dépenses et stock ne montrent pas un historique normalisé de l'auteur, du magasin et de l'opération.
- Le code consulté ne montre pas de journal append-only de mouvements de stock ni de journal d'audit complet.
- Les droits patron/vendeur/magasins ne sont pas encore reliés à ces opérations dans le modèle principal.

Le stockage local et la sauvegarde globale déjà audités ne permettent pas, à eux seuls, de garantir une piste d'audit fiable ni une concurrence multi-vendeurs.

## 2. Contrôles ajoutés au prototype isolé

### `validateAuditEvent`
Vérifie l'enveloppe d'un événement : organisation, magasin, acteur, type et identifiant de cible, opération d'origine, action autorisée et horodatage récent. Les événements doivent être append-only : le serveur doit refuser toute modification ou suppression après création.

### `validateStockAdjustment`
Réserve les corrections de stock au patron, exige un motif et une clé d'idempotence, contrôle l'identité produit/magasin et refuse un résultat négatif ou un mouvement déjà appliqué.

## 3. Tests

Le harnais JavaScript isolé exécute **144 assertions réussies**. Les nouveaux tests couvrent les corrections de stock, les tentatives vendeur, les événements falsifiés, les événements hors magasin, les actions inconnues et les dates invalides.

Ces assertions ne sont pas des tests Firebase Emulator, ne prouvent pas les règles Firestore et ne testent pas plusieurs appareils simultanément.

## 4. Architecture requise avant production

1. Chaque opération métier doit être écrite avec `organizationId`, `storeId`, `actorUid`, `createdAt` serveur et un `operationId` unique.
2. Chaque vente, achat, correction et transfert de stock doit créer un mouvement de stock immuable, lié à l'opération source.
3. Les événements d'audit doivent être créés côté serveur ou dans une transaction fiable ; le client ne doit pas pouvoir choisir librement son acteur ou son horodatage.
4. Le vendeur ne doit pas pouvoir lire les coûts, marges, achats, dépenses ou rapports patron. Les données sensibles doivent être séparées dans des documents sécurisés, pas seulement masquées par l'interface.
5. Les règles Firestore doivent interdire update/delete sur les journaux d'audit et mouvements historiques, et contrôler les rôles/magasins côté serveur.
6. La suspension d'un vendeur doit être vérifiée à chaque opération sensible côté serveur ; retirer un bouton dans l'interface n'est pas suffisant.
7. Le patron doit pouvoir consulter un historique filtrable par magasin, période, vendeur et type d'opération.

## 5. État de livraison

- Prototype de validation : renforcé, non branché à l'application principale.
- `index.html` : non modifié pendant cette étape.
- Règles Firestore réelles : non modifiées et non vérifiées en production.
- Firebase Emulator / tests multi-comptes / multi-appareils : non exécutés.
- Fusion dans `main` : non effectuée.
- Publication : non effectuée.

**Conclusion :** la spécification des droits et de la traçabilité progresse, mais les comptes patron/vendeur et les magasins ne peuvent pas encore être déclarés opérationnels en production.


## Correction — référence produit unique avant déduction du stock (30 novembre 2026)

Le flux de vente retrouvait un produit par son nom et diminuait sa quantité sans vérifier que sa référence était présente et unique. Une fiche produit sans identifiant ou avec un identifiant partagé pouvait donc être vendue avec une diminution de stock non traçable.

Correction appliquée dans `index.html` : lorsqu'une vente correspond à un produit existant, le traitement exige désormais un identifiant chaîne non vide, présent sur une seule fiche. Si ce contrôle échoue, la vente est interrompue avant l'ajout de la vente et avant la déduction du stock. Les ventes sans correspondance avec un produit du stock restent autorisées et ne modifient pas les quantités.

**Tests ciblés :** 4 scénarios réussis (déduction normale, identifiant absent bloqué, identifiant dupliqué bloqué, vente sans produit de stock inchangée). Les 2 scripts inline compilent et les 668 assertions du modèle multi-magasins restent réussies. Tests isolés, sans navigateur ni Firebase Emulator.

Cette validation ne remplace pas un mouvement de stock immuable ni une transaction serveur : la synchronisation multi-appareils et la piste d'audit complète restent à construire. Aucun changement Firebase, fusion ou publication.

## Correction — unicité des transferts et idempotence à la création (30 novembre 2026)

Le contrôle de création vérifiait la présence d'un identifiant et d'une clé d'idempotence, mais ne comparait pas ces valeurs à l'historique des transferts de la même organisation. Il pouvait donc accepter, au niveau du modèle, un transfert réutilisant un identifiant ou une clé déjà employés si aucun mouvement d'expédition correspondant n'était fourni au validateur.

Le validateur `validateStockTransferCreation` accepte maintenant l'historique des transferts comme argument supplémentaire facultatif et refuse :
- un identifiant de transfert déjà utilisé dans la même organisation ;
- une clé d'idempotence déjà utilisée dans la même organisation ;
- un historique mal formé ou déjà incohérent (identifiants/clés en doublon), en mode fermé ;
- tout en permettant la réutilisation de ces valeurs dans une autre organisation.

Quatre assertions supplémentaires couvrent ces cas. Le harnais complet a été exécuté depuis les fichiers relus sur la branche après correction : **672 assertions réussies**.

**Limite de production :** l'historique transmis au validateur doit provenir d'une lecture serveur autoritative et exhaustive. Ce contrôle JavaScript ne crée pas une contrainte d'unicité durable et ne protège pas deux créations simultanées. Le backend doit imposer atomiquement l'unicité de `(organizationId, id)` et `(organizationId, idempotencyKey)`, puis écrire le transfert et son événement d'audit dans la même transaction. Le parcours de transfert reste absent de l'interface principale `index.html` ; aucune intégration Firestore, règle de sécurité, transaction serveur ou livraison multi-boutiques n'est revendiquée.
