# Plan de migration sécurisée des fonctions COMPTIVA

## Inventaire vérifié dans `functions/index.js`

Le dépôt exporte actuellement **29 fonctions : 28 fonctions appelables et 1 tâche planifiée**. Le chiffre de 27 annoncé précédemment doit donc être corrigé. Aucune fonction ne doit être supprimée ou omise pour faire correspondre artificiellement le total.

### A. Paiements et abonnements (5)
1. `submitMerchantPaymentRequest`
2. `getMerchantPaymentRequests`
3. `reviewMerchantPaymentRequest`
4. `startMerchantTrial`
5. `setMerchantMultiStoreEntitlement`

### B. Organisations, magasins et transferts de stock (6)
6. `createOrganizationStore`
7. `createStockTransfer`
8. `getStoreTransferProducts`
9. `getStoreIncomingTransfers`
10. `dispatchStockTransfer`
11. `receiveStockTransfer`

### C. Commandes fournisseurs (3)
12. `createSupplierOrder`
13. `transitionSupplierOrder`
14. `receiveSupplierOrder`

### D. Ventes et dettes (4)
15. `getStoreOpenDebts`
16. `getStoreSaleCatalog`
17. `recordStoreSale`
18. `recordSharedDebtPayment`

### E. Patron, vendeurs et tâches (5)
19. `createPatronTask`
20. `setSellerPresence`
21. `getSellerPatronTasks`
22. `transitionPatronTask`
23. `getPatronDashboard`

### F. Migration des données historiques (2)
24. `previewLegacyDataMigration`
25. `migrateLegacyData`

### G. Assistance commerçant–Créateur (3)
26. `sendSupportMessage`
27. `getSupportTickets`
28. `getSupportConversation`

### H. Rappels automatiques (1 tâche planifiée)
29. `processSubscriptionReminders`

## Règles obligatoires avant tout transfert

- Le Worker doit construire l'identité à partir du résultat de `authenticateFirebaseRequest()`. Une fonction métier ne doit jamais accepter un UID ou un rôle fourni par le navigateur comme preuve d'identité.
- Le compte Créateur doit être séparé des comptes commerçants et vendeurs.
- Chaque lecture/écriture doit contrôler le propriétaire, l'organisation, le magasin, l'adhésion, les permissions précises et l'abonnement selon la fonction.
- Le compte de service Firestore contourne les règles Firestore : ces contrôles doivent être exécutés côté Worker avant l'accès aux données.
- Les opérations de stock, ventes, dettes, paiements et commandes doivent préserver les transactions atomiques et les clés d'idempotence.
- Ne pas remplacer les collections Firestore par D1 et ne pas déplacer les données pendant cette migration.
- Toute fonction migrée doit avoir des tests positifs et négatifs : utilisateur autorisé, autre commerçant, vendeur non affecté, permission absente, abonnement expiré, répétition réseau et données mal formées.

## Ordre de migration proposé

1. **Socle d'identité et d'autorisation** : identité vérifiée, séparation Créateur/commerçant, contrôle du propriétaire, du vendeur, du magasin et de l'abonnement.
2. **Lectures sans écriture** : catalogues, dettes ouvertes, transferts entrants, listes de demandes, tâches, tableau de bord et prévisualisation de migration.
3. **Opérations limitées** : présence vendeur, assistance, tâches patron-vendeur et création d'essai, avec contrôles et idempotence.
4. **Opérations financières et de stock transactionnelles** : ventes, paiements de dettes, commandes fournisseurs et transferts de stock.
5. **Actions sensibles Créateur** : validation manuelle d'un paiement et attribution des droits multi-magasins.
6. **Tâche planifiée et migration historique** : rappels idempotents, puis migration des données en lots avec prévisualisation, contrôle des collisions et conservation de la source.

## Blocage technique identifié

Le socle Firestore Cloudflare fournit maintenant GET/PATCH/DELETE sur documents, des requêtes simples de collection (un filtre, tri et limite) et des primitives de transaction (lecture transactionnelle et commit atomique borné). Il ne couvre pas encore les filtres composites/pagination, toutes les transformations serveur, les batches hors transaction ni une politique de nouvelle tentative complète. Plusieurs fonctions Firebase utilisent `runTransaction()` et `batch()`.

**Il est donc interdit de migrer les fonctions d'écriture avec une succession naïve de lectures et de PATCH.** Il faut compléter et tester les opérations Firestore réellement requises par chaque fonction, puis raccorder les autorisations avant tout accès via compte de service.

## État de l'implémentation vérifié — 9 décembre 2026

Le bloc « État à la date de préparation » ci-dessous décrit un état historique et ne doit plus être lu comme l'état actuel du dépôt. L'audit du code de la branche TEST confirme désormais :

- Le Worker TEST importe et monte `dispatchComptivaStoreRequest`, `createComptivaReadOnlyStoreOperations` et `createComptivaStoreWriteOperations`.
- Le dispatcher applique l'authentification Firebase puis l'autorisation organisation/magasin avant d'exécuter l'opération.
- Les opérations actuellement enregistrées dans ce dispatcher sont les lectures du catalogue, des dettes ouvertes, des transferts entrants, des produits transférables, ainsi que la présence vendeur.
- Les handlers dédiés des autres domaines sont également importés et montés dans le Worker TEST par routes directes : paiements, abonnements, assistance, tâches patron-vendeur, commandes fournisseurs, transferts, ventes, tableau de bord, création de magasin, dettes partagées et migration historique.
- Plusieurs handlers métier authentifient eux-mêmes la requête et appliquent `requireMerchant`, `requireOrganizationStore` ou un contrôle Créateur dédié. Cette protection doit être vérifiée handler par handler ; le fait qu'un module soit monté ne prouve pas sa conformité complète.
- Les tests unitaires dédiés au socle d'autorisation, au dispatcher et aux opérations de magasin sont présents dans `tests/cloudflare-authorization.test.mjs`, `tests/cloudflare-request-auth.test.mjs` et `tests/cloudflare-store-api.test.mjs`.

### Statut de certification à ne pas confondre

La présence et le montage des handlers sont confirmés par lecture du code. Cela ne certifie pas encore l'équivalence fonctionnelle de chacune des 29 fonctions Firebase, ni l'exécution réussie de toutes les suites, ni l'isolation réelle sur l'ensemble des routes. Les opérations financières, stock et migration doivent en particulier être testées avec des identités distinctes, des permissions refusées, des abonnements expirés, des répétitions/idempotence et des erreurs transactionnelles.

Le Worker métier TEST est un déploiement distinct du Worker public. Aucun changement de données de production, de secret ou de configuration Firebase de production n'est autorisé dans cette phase.

## État à la date de préparation

- Branche isolée : `test/cloudflare-firebase-foundation`.
- PR #14 en brouillon, non fusionnée.
- Aucune fonction métier n'est encore raccordée au Worker.
- Aucun secret de service, aucune donnée réelle et aucun déploiement utilisés.
- Les tests actuels sont des tests automatisés/émulateurs ; les tests sur un Worker et un projet Firebase de test restent à faire.

## État de certification automatisée — exécution GitHub Actions #474 (9 décembre 2026)

Résultats relus dans les journaux de l'exécution #474 :

- Les trois jobs GitHub Actions sont terminés avec la conclusion `success`.
- La suite Node.js affiche **133 tests, 133 réussis, 0 échec et 0 ignoré**.
- Les tests couvrent notamment l'identité Firebase, l'isolation des organisations/magasins, les permissions vendeur, les abonnements expirés, les transactions Firestore, les ventes, dettes, transferts, commandes fournisseurs, paiements, tâches, assistance et rappels.
- La connexion réelle au projet Firebase TEST confirme l'authentification Google ainsi que l'écriture et la lecture Firestore.
- Les deux audits npm (racine et dossier `functions`) indiquent zéro vulnérabilité connue au moment de l'exécution.
- Un avertissement Node.js de dépréciation du module `punycode` apparaît dans les journaux ; il n'a pas fait échouer les jobs et reste à surveiller.

**Limite importante :** cette exécution n'est pas le workflow d'intégration live métier distinct qui exécute les 36 contrôles avec des comptes et documents temporaires. Ces 36 contrôles restent à lancer sur la branche TEST. Les 133 tests réussis ne remplacent pas cette validation métier live, et ne certifient pas encore la parité complète des 29 exports Firebase.


## État de certification TEST — mise à jour après correction vendeur (9 décembre 2026, 17:41 UTC)

Résultats vérifiés dans les journaux GitHub Actions et Cloudflare TEST :

- Le contrôle de cohérence d'appartenance vendeur (member.organizationId lorsqu'il est renseigné) a été ajouté dans cloudflare-authorization.mjs, avec un test de non-régression dans tests/cloudflare-authorization.test.mjs. Le test ciblé passe.
- Suite Cloudflare métier : **146 tests réussis, 0 échec, 0 ignoré** (run GitHub Actions associé au commit 1419d40d186d115d2ce7a095c71ac7cd003a81b7).
- Suite Cloudflare/Firebase foundation : **133 tests réussis, 0 échec, 0 ignoré** (run associé au commit 855791038fe7938a4be1ac88156ea7bb3815042b).
- Suite unitaire des Cloud Functions dans le job d'intégration : **8 tests réussis, 0 échec, 0 ignoré**.
- Intégration métier sur Worker TEST et Firebase TEST : le journal affiche **36 contrôles réussis, 0 ignoré** ; le job est terminé avec succès. Les journaux confirment la suppression des identités Auth et des documents métier temporaires créés pour ce test.
- Déploiement Worker métier TEST : job terminé avec succès ; contrôle du Cron enregistré et contrôle de santé du Worker TEST terminés avec succès. Il s'agit du Worker TEST isolé, pas du Worker public.
- Audits npm racine et functions : zéro vulnérabilité connue (info, low, moderate, high, critical et total à zéro).
- Avertissements non bloquants encore visibles : dépréciation Node.js du module punycode et avertissement des actions GitHub ciblant Node.js 20. Ils restent à traiter, mais n'ont pas fait échouer ces exécutions.

### Couverture des 29 exports : limite à conserver

Les 29 exports Firebase sont toujours présents dans l'inventaire et leurs routes/handlers ou l'opération planifiée correspondants sont montés dans le Worker TEST. Les 36 contrôles live couvrent les parcours métier listés dans leurs journaux. **Limite de paiement à ne pas masquer :** faute de numéro bénéficiaire de test configuré, la soumission d'une demande de paiement est vérifiée en live sur le refus serveur lorsqu'un fournisseur n'est pas configuré ; le chemin positif d'écriture transactionnelle est couvert par le test unitaire du handler, mais n'a pas encore été exécuté contre Firebase TEST avec un fournisseur de test configuré. Ne pas déclarer ce chemin positif live certifié.

La correspondance des 29 exports au Worker est donc vérifiée au niveau inventaire/montage et largement couverte par les suites, mais la parité complète n'est pas encore certifiée pour chaque cas métier et chaque branche d'erreur. Aucun de ces résultats ne certifie la production.
