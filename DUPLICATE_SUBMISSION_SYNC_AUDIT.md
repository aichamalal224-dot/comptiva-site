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

## Vérification ciblée — remboursements et écritures financières concurrentes (29 novembre 2026)

La fonction réelle `saveForm` relit le solde d'une dette depuis la base locale, calcule le montant déjà payé avec `debtLedger`, refuse un montant supérieur au solde observé, puis ajoute un paiement dans `db.payments`. Cette séquence est locale et n'est pas protégée par une transaction Firestore. Deux appareils peuvent donc lire le même solde restant et chacun enregistrer un remboursement qui, pris séparément, semble valide mais dont le total combiné dépasse la dette.

Le prototype `multi-store-model.js` fournit bien `validateDebtPayment`, avec vérification de l'identifiant du paiement, de la clé d'idempotence, de l'historique, du montant restant et de la provenance de l'acteur. Les tests associés figurent dans `multi-store-model.test.js`, dont le harnais annonce 474 assertions. Mais ce validateur est un pré-contrôle JavaScript : le commentaire du modèle exige explicitement que le serveur répète les lectures, le contrôle d'idempotence et l'écriture du paiement + solde dans une transaction Firestore. Aucun service transactionnel de ce type n'est raccordé à `saveForm` dans l'application principale.

**Décision :** aucune correction partielle du formulaire n'est présentée comme une garantie contre les remboursements concurrents. Un verrou d'interface ne couvrirait ni les autres appareils ni les requêtes simultanées. La correction de production exige un endpoint/service de confiance qui réalise atomiquement le contrôle du solde, l'enregistrement du paiement et l'enregistrement de sa clé d'idempotence, puis renvoie le résultat confirmé au client.

**Vérifications réellement effectuées :** lecture des fonctions de formulaire et de synchronisation dans `index.html`, lecture du validateur et des tests du prototype. Le nombre de 474 assertions est le libellé du harnais précédemment exécuté dans un environnement isolé ; il ne signifie pas que les remboursements concurrents ont été testés sur Firebase. Aucun test multi-appareils, transaction Firestore réelle ou émulateur n'a été exécuté dans cette étape.


## Vérification approfondie de la fusion locale / Firestore (29 novembre 2026)

Relecture de la version complète de `index.html` sur la branche de travail :

- `krediUseAccountStore(uid)` sépare bien les clés de stockage local par UID (`comptiva_user_v1_<uid>` et abonnement correspondant). Le listener Auth change ces clés à la connexion et revient aux clés invité à la déconnexion. C'est un point positif du cloisonnement local, mais cela ne remplace pas les règles Firestore ni un test réel avec deux comptes.
- Le document distant est contrôlé structurellement et financièrement avant fusion. Toutefois, `krediRemoteDBIsStructurallyValid` n'exige pas que chaque ligne possède un identifiant : elle valide l'identifiant seulement lorsqu'il existe.
- `krediMergeDatabases` utilise alors `String(item.id || JSON.stringify(item))) comme clé. Deux lignes distinctes sans identifiant mais avec le même contenu JSON peuvent donc être regroupées en une seule pendant la fusion. Le risque concerne les catégories dont le validateur financier n'impose pas lui-même un identifiant obligatoire.
- La fusion par identifiant choisit une version locale ou distante selon le marqueur pending, mais ne dispose ni d'horodatage/version par enregistrement, ni de résolution de conflit, ni de marqueur de suppression. Une suppression locale ne peut donc pas être distinguée de l'absence d'une ligne sur un autre appareil ; une ligne distante peut réapparaître lors d'une fusion.
- Le marqueur pending est stocké dans localStorage par UID et le verrou d'écriture reste propre à l'instance JavaScript. Cela ne coordonne pas deux appareils et ne transforme pas le remplacement du document Firestore en opérations atomiques.

**Décision de correction :** ne pas modifier la fusion à l'aveugle. Rendre les identifiants obligatoires peut bloquer des données historiques déjà présentes ; ajouter des tombstones ou des versions nécessite une règle de migration et de conflit documentée. Il faut d'abord inventorier les enregistrements historiques sans ID, définir leur traitement sans perte, puis tester la migration sur une copie de données.

**Vérifications réellement effectuées :** lecture complète du fichier brut de la branche (236 575 caractères, fermeture `</html>` présente), inspection des fonctions de sélection du stockage par UID, validation du snapshot, fusion, file d'écriture et déconnexion. Aucune donnée commerçant n'a été lue ni modifiée. Aucun test navigateur, multi-comptes, multi-appareils, Firebase Emulator ou Firestore réel n'a été exécuté dans cette étape.


## Correction d'interface — confirmations après sauvegarde locale (30 novembre 2026)

La relecture ciblée précise le constat initial : **un verrou anti-double-submit existe déjà dans `saveForm(e)`**. Le formulaire bloque une seconde soumission sur la même instance avec `form.dataset.comptivaSaving`, désactive le bouton et libère le verrou dans `finally`. Il ne coordonne pas les autres onglets, navigateurs ou appareils et n'assure pas l'idempotence serveur.

En revanche, plusieurs messages de réussite étaient affichés avant l'appel à `saveDB()` (notamment vente et achat). Si l'écriture locale échouait, l'opération était restaurée mais un message positif avait déjà pu être montré. Les messages anticipés ont été supprimés dans le formulaire : un message unique apparaît désormais seulement après le retour positif de `saveDB()` : « Opération enregistrée sur cet appareil. Vérifiez l’état de synchronisation. » Cette formulation ne prétend pas que Firebase a confirmé l'écriture.

**Contrôle effectué après modification :** le formulaire ne contient plus qu'un seul appel de confirmation, situé après le contrôle d'échec de `saveDB()`. Aucun test de double-clic en navigateur, aucun test Firebase Emulator et aucun test multi-appareils n'ont été exécutés. Aucun déploiement ni merge.
