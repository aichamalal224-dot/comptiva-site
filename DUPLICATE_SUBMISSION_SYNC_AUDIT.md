# Audit COMPTIVA — doubles soumissions et synchronisation (29 novembre 2026)

## Périmètre
Relecture statique de `index.html` sur la branche `comptiva/monthly-stability-audit`. Aucun compte commerçant, aucune donnée réelle, aucun document Firestore et aucune branche de lancement n'ont été modifiés. Aucun déploiement ni merge.

## Constat 1 — Soumission du formulaire
La fonction `saveForm(e)` traite les opérations de façon synchrone et écrit les ventes, achats, dépenses, clients, dettes et remboursements dans les tableaux locaux avant d'appeler `saveDB()`. Pour une vente, elle peut également diminuer le stock et créer une dette liée.

La fonction ne possède pas de verrou anti-double-soumission ni de clé d'idempotence issue du formulaire. Un double clic ou deux événements submit très rapprochés peuvent donc créer deux opérations distinctes avec deux identifiants générés séparément. Le contrôle de solde d'un remboursement est fait côté client avant l'écriture locale ; deux appareils ou deux sessions peuvent donc valider chacun un remboursement à partir d'un solde obsolète.

**Décision :** pas de patch superficiel avec un simple booléen. La fonction comporte de nombreux retours anticipés et les écritures peuvent toucher plusieurs tableaux à la fois. Un verrou uniquement dans l'interface ne garantit pas l'idempotence entre appareils. La correction fiable doit combiner une protection d'interface correctement libérée, une clé d'opération stable et une validation atomique côté serveur avant d'être annoncée comme sûre.

## Constat 2 — File d'envoi cloud
Points positifs relevés :
- `saveDB()` tente d'abord l'écriture locale et ne confirme pas l'opération si localStorage échoue.
- `krediQueueCloudSave()` marque les données comme en attente avant de tenter l'envoi.
- `krediSaveInFlight` limite les écritures simultanées depuis cette instance.
- Après une écriture, le code compare le contenu courant au payload envoyé et relance la file si une nouvelle modification est apparue.
- Les snapshots entrants sont fusionnés en privilégiant les données locales lorsque le marqueur de modifications en attente est présent.
- Les données distantes structurellement ou financièrement invalides sont refusées avant fusion.

## Constat 3 — Limite multi-appareils non résolue
L'écriture Firestore reste un remplacement du document complet `users/{uid}/comptivaData/main` par `.set({db: ...})`. Il n'y a pas de numéro de version serveur, de transaction conditionnelle, de comparaison de révision ni de journal d'opérations atomique.

La fusion par identifiant protège certains ajouts indépendants, mais ne résout pas deux modifications concurrentes du même enregistrement : la valeur locale privilégiée peut remplacer une valeur plus récente de l'autre appareil. L'absence de marqueurs de suppression (tombstones) laisse aussi un risque de réapparition d'une ligne supprimée si elle subsiste sur un autre appareil.

Le verrou `krediSaveInFlight` est local à un onglet/instance ; il ne coordonne pas deux téléphones ou deux navigateurs.

## Conclusion et suite nécessaire
- Ne pas déclarer la prévention des doubles enregistrements ni la synchronisation multi-appareils comme garanties.
- Priorité de correction : opérations financières idempotentes et transactionnelles côté serveur, puis versionnement/conflit explicite des données synchronisées et marqueurs de suppression.
- Conserver l'architecture actuelle pour cette étape : aucune refonte métier ni nouveau module ajouté.
- Avant tout patch, définir les règles de conflit et le comportement hors ligne afin de ne pas perdre de données existantes.

## Vérifications réellement effectuées
- Relecture du code de `saveForm`, `saveDB`, `krediMergeDatabases`, du listener Firestore `onSnapshot` et de `krediQueueCloudSave`.
- Aucun test navigateur, double-clic réel, test Firebase Emulator, test Firestore réel ou test multi-appareils exécuté.
- Aucun code métier ni donnée commerçant modifié dans cette étape.
