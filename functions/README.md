# COMPTIVA — opérations multi-magasins sécurisées

Ce service Firebase Functions (région `europe-west9`) fournit les opérations de confiance suivantes :

- `dispatchStockTransfer` : débit atomique du magasin source et mouvement immuable.
- `receiveStockTransfer` : réception partielle ou complète, crédit limité aux unités acceptées, déduplication par clé d'idempotence.
- `recordSharedDebtPayment` : enregistrement atomique d'un remboursement et recalcul du solde, y compris lorsqu'il est encaissé dans un magasin différent de celui qui porte la dette. Le champ `storeId` désigne le magasin d'encaissement ; `debtStoreId` désigne le magasin d'origine de la dette (facultatif, égal à `storeId` par défaut). Un vendeur doit avoir `payments:create` dans les deux magasins. La clé d'idempotence est globale à l'organisation afin d'empêcher un double encaissement depuis deux magasins.
- `getPatronDashboard` : consolidation des ventes, dettes, remboursements et alertes de stock par magasin, patron uniquement. Le service signale les données historiques encore présentes dans `users/{uid}/comptivaData/main` et ne les additionne pas aux totaux avant migration.

## Schéma attendu

- `organizations/{orgId}/stores/{storeId}/products/{productId}` : `organizationId`, `storeId`, `quantity`, `alertAt`.
- `organizations/{orgId}/stores/{storeId}/debts/{debtId}` : `organizationId`, `storeId`, `clientId`, `amount`, `paidAmount`, `remaining`.
- `organizations/{orgId}/stores/{storeId}/payments/{paymentId}`.
- `organizations/{orgId}/stores/{storeId}/sales/{saleId}` : `total` en GNF entier.
- `organizations/{orgId}/transfers/{transferId}` : `organizationId`, `fromStoreId`, `toStoreId`, `productId`, `quantity`, `status`, `idempotencyKey`.
- `organizations/{orgId}/stockMovements/{movementId}` et `organizations/{orgId}/transferReceipts/{receiptId}` : journal d'audit immuable.

## Limites avant mise en production

Les données opérationnelles historiques sont encore dans `users/{uid}/comptivaData/main`. Ce service ne les migre pas et ne les modifie pas. Les écrans principaux ne sont pas encore raccordés à ces appels et les documents multi-magasins ne sont pas encore migrés/remplis. Il faut donc effectuer une migration contrôlée avec sauvegarde et tests d'intégration Emulator avant d'activer ces fonctions pour les commerçants. Ne pas déployer tant que ces étapes ne sont pas validées.
