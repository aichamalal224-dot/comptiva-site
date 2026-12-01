# COMPTIVA — Matrice de tests de sécurité Firestore multi-magasins

Statut : spécification de tests, non exécutée. Date : 27 novembre 2026.

## État constaté dans le dépôt

- Aucun fichier `firestore.rules`, `firebase.json`, configuration d'émulateur Firestore ou suite de tests de règles n'a été trouvé à la racine de la branche audit.
- `FIRESTORE_SUBSCRIPTION_RULES_PATCH.txt` est un texte de consignes pour un bloc d'abonnement. Ce n'est pas le fichier complet des règles et il ne prouve pas que ces règles sont publiées dans le projet Firebase.
- Il est donc impossible de certifier les règles actuellement actives ou de les remplacer sans risque. Ne pas publier de règles construites à partir de cette seule matrice.

## Frontière de confiance obligatoire

1. L'identité de l'acteur vient exclusivement de `request.auth.uid` / du jeton Firebase vérifié.
2. L'organisation, le rôle et les magasins affectés doivent être lus depuis des documents d'adhésion protégés, pas acceptés depuis les champs du formulaire ou un objet envoyé par le navigateur.
3. Un client ne peut ni s'ajouter comme propriétaire, ni s'attribuer un rôle, ni changer son affectation, ni écrire un événement d'audit au nom d'un autre utilisateur.
4. Les champs initiaux `id`, `organizationId`, `storeId`, `createdBy` et `createdAt` sont immuables après création.
5. Les dates d'écriture doivent être validées côté règles avec `request.time` ou générées par un serveur de confiance. Les champs d'audit sensibles ne doivent pas être laissés au choix du client.
6. Les écritures touchant plusieurs documents (vente + stock, remboursement + dette, transfert entre magasins) doivent utiliser des transactions/batches validés côté serveur ou un protocole idempotent. Les règles seules ne garantissent pas la cohérence métier d'un flux mal conçu.

## Comptes de test requis

- Patron actif de l'organisation A.
- Vendeur actif affecté uniquement au magasin A1.
- Vendeur actif affecté uniquement au magasin A2.
- Vendeur suspendu de l'organisation A.
- Patron/propriétaire d'une organisation B.
- Utilisateur authentifié sans adhésion.
- Utilisateur non authentifié.

Les identifiants de ces comptes doivent être des UID de test, jamais des UID de production.

## Matrice lecture / écriture

| # | Scénario | Résultat attendu |
|---|---|---|
| 1 | Patron A lit l'organisation A | Autorisé |
| 2 | Patron A lit les magasins A1 et A2 | Autorisé |
| 3 | Vendeur A1 lit les données de A1 | Autorisé selon permissions |
| 4 | Vendeur A1 lit les données de A2 | Refusé |
| 5 | Vendeur A1 lit une organisation B | Refusé |
| 6 | Patron B lit l'organisation A | Refusé |
| 7 | Utilisateur sans adhésion lit A1 | Refusé |
| 8 | Utilisateur non connecté lit des données privées | Refusé |
| 9 | Vendeur suspendu lit A1 | Refusé |
| 10 | Vendeur A1 crée une vente attribuée à son propre UID dans A1 | Autorisé si action permise |
| 11 | Vendeur A1 crée une vente avec `createdBy` égal à l'UID d'un autre compte | Refusé |
| 12 | Vendeur A1 écrit une vente avec `organizationId` B ou `storeId` A2 | Refusé |
| 13 | Vendeur tente de modifier son rôle, son statut ou ses magasins affectés | Refusé |
| 14 | Vendeur tente de créer/modifier l'adhésion d'un autre membre | Refusé |
| 15 | Vendeur tente de supprimer ou annuler une vente validée | Refusé par défaut |
| 16 | Vendeur tente de modifier `createdBy`, `createdAt`, `storeId` ou `organizationId` d'une opération existante | Refusé |
| 17 | Patron modifie une opération de son organisation avec auteur de modification vérifiable | Autorisé selon action |
| 18 | Vendeur tente d'écrire dans le journal d'audit protégé | Refusé |
| 19 | Client tente de créer un faux événement d'audit avec un autre acteur | Refusé |
| 20 | Vendeur tente une lecture par requête qui pourrait retourner des documents d'un magasin non affecté | Refusé par les règles, pas seulement filtré par l'interface |
| 21 | Une opération est rejouée avec le même identifiant/idempotency key | Aucun doublon financier ou de stock |
| 22 | Deux vendeurs vendent simultanément le dernier article disponible | Pas de stock négatif ni de vente perdue silencieusement |
| 23 | Transfert A1 vers A2 : tentative de réception sans expédition valide | Refusé |
| 24 | Transfert rejoué deux fois | Un seul mouvement net de stock |
| 25 | Échec réseau au milieu d'une opération | État récupérable, sans double débit/crédit |
| 26 | Client avec horloge avancée tente `trialEnd` au-delà de `request.time + 14 jours` | Refusé par les règles ; aucun essai de plus de 14 jours |
| 27 | Client avec horloge reculée tente `trialStart` différent de `request.time` ou des dates incohérentes | Refusé par les règles ; aucune date client ne devient une preuve serveur |



### Cas supplémentaires — horloge de l'appareil et essai gratuit

Le code `startTrial()` calcule actuellement `trialEnd` avec `new Date()` sur l'appareil, tandis que `trialStart` utilise `FieldValue.serverTimestamp()`. Le calcul client ne doit donc jamais être considéré comme une autorité. Le bloc de règles candidat archivé impose `trialStart == request.time` et `trialEnd <= request.time + duration.value(14, 'd')` ; les scénarios 26 et 27 doivent être exécutés contre les règles réellement candidates dans l'Emulator. Tant que les règles complètes réellement publiées ne sont pas récupérées et testées, la durée maximale de l'essai n'est pas certifiée en production.

## Conditions d'acceptation avant activation

- Les tests 1 à 20 doivent être exécutés avec Firebase Emulator Suite et les règles réelles candidates.
- Les tests 21 à 25 exigent en plus des tests d'intégration transactionnels et multi-clients ; ils ne sont pas prouvés par un test de règles isolé.
- Tester les requêtes réelles utilisées par l'application : Firestore peut refuser une requête si ses contraintes ne garantissent pas que tous les résultats respectent les règles.
- Conserver les tests de régression de l'accès commerçant existant et du compte Créateur.
- Exécuter un test négatif inter-organisation avec les comptes séparés, puis vérifier qu'aucune donnée privée n'est retournée.
- Ne migrer aucune donnée réelle tant que ces tests ne passent pas et qu'une sauvegarde restaurable n'a pas été vérifiée.

## Bloqueurs actuels

- Règles Firestore complètes manquantes dans le dépôt.
- Configuration Firebase/émulateur et dépendances de test absentes de la racine auditée.
- Schéma multi-magasins non intégré à l'application.
- Aucune preuve de tests avec de vrais comptes Firebase ni de synchronisation multi-appareils.

**Conclusion :** cette matrice rend les exigences de sécurité vérifiables, mais elle n'active aucun droit et ne constitue pas une règle Firestore à copier-coller. La prochaine étape sûre est de récupérer le fichier complet des règles réellement utilisé par le projet et sa configuration, puis de construire les tests Emulator sur cette base.


## Exécution réelle — 1er décembre 2026

- Le fichier candidat `firestore.rules` a été ajouté à la branche d'audit à partir des règles communiquées par le propriétaire du projet.
- Configuration Firestore Emulator et six tests automatisés initiaux, puis un septième test de concurrence à deux clients ajouté.
- Premier passage : 5 tests sur 6 ont réussi ; le test d'écriture avec abonnement actif a révélé une erreur de syntaxe/usage dans `hasActiveSubscription` : `sub.exists()` n'est pas une fonction disponible dans les règles Firestore.
- Correction candidate appliquée : vérification avec `exists(/databases/$(database)/documents/merchantSubscriptions/$(merchantUid))`.
- Exécution suivante GitHub Actions : **7 tests réussis**, run `46608333276` (événement push sur la branche d'audit). Le contrôle syntaxique CI a également validé les 2 blocs JavaScript inline détectés dans `index.html`.

Les sept tests couvrent : lecture privée par UID, refus inter-comptes, écriture avec abonnement actif et refus après expiration, création d'un essai limité à 14 jours, interdiction de modifier son propre abonnement, accès à l'annuaire, refus par défaut sur les chemins non déclarés et conservation de deux ajouts indépendants lors de sauvegardes transactionnelles concurrentes depuis deux clients Emulator.

**Limites :** ces tests valident le fichier candidat dans l'émulateur, pas les règles actuellement publiées dans le projet Firebase. Ils ne testent pas encore les droits patron/vendeur/magasins ni les opérations multi-documents transactionnelles. Aucune règle de production n'a été publiée.


## Renforcement complémentaire — annuaire commerçant

Le 1er décembre 2026, les règles candidates `merchantDirectory/{merchantUid}` ont été durcies :
- UID du document obligatoirement égal à l'UID authentifié ;
- `email`, `displayName` et `updatedAt` obligatoires à la création ;
- types chaîne vérifiés pour l'e-mail et le nom affiché ;
- `updatedAt` doit correspondre à `request.time` à la création et à chaque mise à jour ;
- `createdAt`, lorsqu'il est fourni, doit également être un horodatage serveur ;
- mise à jour limitée à `email`, `displayName` et `updatedAt`.

Le code d'inscription existant `krediTrackMerchant()` écrit précisément `uid`, `email`, `displayName` et `updatedAt` avec `serverTimestamp()`, ce qui est compatible avec ces contraintes.

Des tests négatifs supplémentaires couvrent l'usurpation d'UID, l'horodatage falsifié et l'absence de champ obligatoire. Le workflow GitHub Actions `46609820380` a réussi : **7 tests Emulator passent**, et le contrôle syntaxique valide les 2 blocs JavaScript inline détectés.


## Mise à jour de l'exécution — 1er décembre 2026, 10:43 UTC

Le workflow GitHub Actions `46629281981` a terminé avec le statut **success** sur le commit `5d39deb42ffc9b38722aac46b6dc7e6ea9a82a16`.

Résultats du journal CI :
- **10 tests Firestore Emulator réussis**.
- Contrôle de syntaxe : **2 blocs JavaScript inline** vérifiés.
- Le test de fusion charge et exécute la fonction de production `krediMergeDatabases()` extraite de `index.html`. Il vérifie la conservation d'ajouts indépendants et la priorité locale pour un identifiant présent dans les deux copies.
- Le test intitulé « allows concurrent transactional writes… » vérifie que les règles autorisent les transactions concurrentes sur le document. Il utilise un algorithme de test dédié et **ne lance pas le code réel `krediQueueCloudSave()` de l'application**.

Cette suite teste le fichier candidat `firestore.rules` dans un projet Emulator de démonstration. Elle ne confirme toujours pas le contenu des règles actives dans Firebase Production et ne constitue pas un test de bout en bout de deux appareils. Les sections historiques ci-dessus décrivent l'état du dépôt au moment où elles ont été écrites ; le présent relevé est l'état le plus récent.


## État de validation courant — 1er décembre 2026, 10:51 UTC

Le workflow 46630512410 sur le commit 03d9cdd1c8d954974650bc5a9675edd0ff34bd83 est terminé avec succès :
- 10 tests de règles Firestore dans l'émulateur ;
- contrôle syntaxique des 2 blocs JavaScript inline ;
- aucune erreur dans les étapes CI.

La tentative précédente 46630498481 avait échoué pendant les tests Emulator après le retrait du contrôle de conflit. La version consolidée et la documentation ont ensuite été validées par 46630512410.

**Synchronisation multi-appareils :** le code applicatif emploie une transaction Firestore qui relit la copie serveur et fusionne les lignes par identifiant. Les ajouts indépendants sont conservés dans le scénario de test transactionnel. En cas de même identifiant modifié sur deux appareils, la fusion garde actuellement la priorité locale : il n'existe pas encore de comparaison à trois versions ni d'écran de résolution. Le test de transaction concurrente est un test dédié dans la suite Emulator, pas un appel à la file réelle krediQueueCloudSave().

**Règles Firebase en production :** non vérifiées et non modifiées. firestore.rules est le candidat de la branche d'audit uniquement.

**Reste à faire avant certification :** tester le vrai cycle Auth + snapshot + krediQueueCloudSave() avec deux clients Emulator ; introduire une base de synchronisation versionnée pour résoudre les conflits ; traiter les suppressions de façon répliquée ; effectuer des essais sur deux appareils réels. Aucun merge ni déploiement n'a été autorisé ou effectué.
