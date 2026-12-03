# COMPTIVA — Audit complémentaire de fusion multi-appareils

Date de révision : 30 novembre 2026  
Branche : `comptiva/monthly-stability-audit`

## Rectification après relecture du code actuel

Le rapport précédent contenait trois constats devenus inexacts après les corrections déjà présentes dans `index.html`. La relecture du chemin actuel confirme :

1. Le snapshot distant est contrôlé structurellement et financièrement avant fusion.
2. La copie locale est également contrôlée structurellement et financièrement avant fusion.
3. Le résultat combiné est de nouveau contrôlé structurellement et financièrement avant son enregistrement local.
4. Le marqueur `comptiva_pending_{uid}` donne priorité à la copie locale lorsqu'une synchronisation est en attente.
5. Le verrou `krediApplyingCloud` évite que l'application d'un snapshot déclenche elle-même une sauvegarde.
6. L'écoute vérifie l'UID actif avant d'appliquer les données.

Les anciens constats « validation locale incomplète » et « résultat fusionné non revalidé » sont donc retirés pour le chemin actuellement relu. Cela confirme la présence de ces garde-fous dans le code, pas leur validation par des essais Firebase réels.

## Risques toujours ouverts

### A. Suppressions non représentées

La fusion est une union des lignes par identifiant. Aucun tombstone ni journal de suppression répliqué n'est présent dans ce chemin. Une ligne supprimée sur un appareil peut donc réapparaître si un autre appareil conserve une copie ancienne.

### B. Conflits de modification silencieux

Pour un même identifiant, `krediMergeDatabases` choisit l'objet d'une seule source selon `preferLocal`. Il n'existe ni version par ligne, ni comparaison fiable de dernière modification, ni résolution explicite de conflit. Une modification concurrente peut être remplacée.

### C. Écriture transactionnelle — correction appliquée, validation encore requise

La sauvegarde de la branche utilise maintenant `runTransaction()` : elle relit le document serveur à chaque tentative, fusionne les lignes par identifiant avec la copie locale, revalide le résultat puis écrit le document dans la même transaction. Cela protège les ajouts indépendants de deux appareils contre un simple écrasement par un `.set()` basé sur une lecture ancienne. Le verrou transactionnel Firestore arbitre les changements concurrents du document.

Limites : ce n'est pas encore une résolution complète des modifications concurrentes du même enregistrement. La copie locale gagne pour un même identifiant ; il n'existe toujours pas de version par ligne ni de comparaison fiable de dernière modification.

### D. Snapshot reçu pendant une sauvegarde — mise en attente appliquée

Le listener `onSnapshot` n'applique plus directement un instantané pendant `krediSaveInFlight`. Il marque l'événement comme différé ; après la transaction, le code relit le document depuis le serveur et passe cet instantané au même traitement validant/fusionnant. Cette correction statique doit encore être exercée avec deux sessions réelles dans Firebase Emulator.

## Tests

- Relecture statique des validations locale, distante et après fusion : effectuée.
- Relecture statique du choix de conflit et de l'absence de tombstones : effectuée.
- Relecture statique de l'écriture transactionnelle et de la reprise du snapshot différé : effectuée.
- Tests automatisés des règles Firestore : ajoutés au dépôt et en cours d'exécution CI au moment de cette révision.
- Test d'intégration de la fonction de synchronisation de l'application avec deux sessions Emulator : NON EXÉCUTÉ.
- Tests de concurrence réelle sur deux appareils : NON EXÉCUTÉS.
- Reproduction concurrente navigateur/Firebase Emulator : NON EXÉCUTÉE.
- Essais réels téléphone/ordinateur et multi-appareils : NON EXÉCUTÉS.

## Correction robuste encore nécessaire

1. Définir une migration versionnée avec identifiant stable de mutation et version par ligne.
2. Répliquer les suppressions par tombstones et définir une politique sûre de purge.
3. Ajouter un mécanisme explicite de résolution des modifications concurrentes.
4. Remplacer l'écriture complète non conditionnelle par des transactions ou un contrôle de version côté serveur.
5. Traiter le snapshot reçu pendant une écriture en cours sans perdre l'événement ni écraser une version plus récente.
6. Tester deux sessions simultanées, suppressions, modifications concurrentes, hors-ligne prolongé, reprise réseau, répétitions et changement de compte dans Firebase Emulator.

## Conclusion

Les garde-fous de validation, la transaction de fusion et la mise en attente des snapshots sont maintenant présents dans la branche d'audit. La synchronisation n'est pas encore certifiée pour la production : les suppressions restent non répliquées, les conflits sur un même identifiant restent résolus par priorité locale et les scénarios Emulator à deux sessions ainsi que les essais sur appareils restent à exécuter.

Aucune donnée de production n'a été modifiée. Aucun merge ni déploiement n'a été effectué.


## Mise à jour des preuves — 1er décembre 2026

Le workflow GitHub Actions `46629281981` sur le commit `5d39deb42ffc9b38722aac46b6dc7e6ea9a82a16` est terminé avec succès :
- 10 tests Firestore Emulator réussis ;
- syntaxe de 2 blocs JavaScript inline vérifiée ;
- la fonction réelle `krediMergeDatabases()`, extraite de `index.html`, est exécutée directement dans un test isolé.

**Limite importante de la preuve :** le test de concurrence restant dans `tests/firestore.rules.test.js` utilise une fonction de test qui effectue des transactions sur le document. Il vérifie les permissions des règles et le comportement de transactions Firestore, mais n'appelle pas la fonction applicative `krediQueueCloudSave()`. Le test de fusion exécute seulement la fonction pure `krediMergeDatabases()`, pas l'ensemble du cycle Auth + listener + file d'écriture. Il serait donc inexact de dire que la synchronisation réelle de l'application à deux appareils est déjà testée.

Le code actuel relit le document serveur dans une transaction, fusionne puis écrit ; les snapshots reçus pendant la transaction sont différés puis relus depuis le serveur. Les risques de conflit sur un même ID et de suppression restent ouverts. Aucun test de bout en bout à deux sessions Emulator ni test sur deux appareils physiques n'a encore été exécuté.


## Rectification du correctif de conflit — 1er décembre 2026

Le blocage automatique fondé uniquement sur une différence entre copie locale et copie distante a été retiré. Sans copie de base commune (dernier état confirmé synchronisé), cette comparaison ne permet pas de savoir si la version distante est une ancienne version normale ou une modification concurrente indépendante. Le blocage pouvait donc empêcher une modification hors ligne légitime de se synchroniser.

La branche revient au mécanisme transactionnel de fusion précédent, avec priorité locale en cas de même identifiant. Ce comportement conserve les ajouts indépendants, mais **ne résout pas les conflits de modifications concurrentes**. La résolution correcte exige un état de base versionné par appareil ou un journal de mutations avec versions/identifiants idempotents, puis un test à deux sessions Emulator. Aucune politique automatique de fusion de ventes, paiements ou dettes ne doit être ajoutée sans cette base.


## Correctif de fusion à trois versions — 1er décembre 2026

Une base de synchronisation par compte (`comptiva_sync_base_<uid>`) est maintenant conservée après une synchronisation confirmée. La fusion applicative compare la base commune, la copie locale et la copie distante :
- modification locale seule : la version locale est gardée ;
- modification distante seule : la version distante est gardée ;
- ajouts indépendants : les deux sont conservés ;
- suppression d'un côté sans changement de l'autre : la suppression est propagée ;
- modifications divergentes du même identifiant (ou ajout simultané du même identifiant) : synchronisation mise en pause et conflit conservé dans `comptiva_sync_conflicts_<uid>`.

La transaction `krediQueueCloudSave()` utilise désormais cette fusion à trois versions au lieu de choisir systématiquement la copie locale. Le gestionnaire de snapshot applique la même règle. La comparaison JSON canonique trie les clés d'objet pour éviter les faux conflits dus à l'ordre des propriétés.

**Limites restantes :** aucune interface de résolution des conflits n'est encore intégrée ; un conflit réel conserve les deux copies et nécessite une intervention. Les lignes sans identifiant stable ne peuvent pas bénéficier d'une réplication fiable des suppressions. Les tests ajoutés extraient et exécutent la fonction pure de fusion réelle depuis `index.html`, mais ne pilotent pas encore le cycle Auth + snapshot + file de sauvegarde avec deux clients Emulator. Les essais physiques sur appareils restent à faire.

Validation CI du code applicatif : workflow `46635700790` terminé avec succès (syntaxe et suite existante). La suite étendue des tests de fusion trois versions a depuis été exécutée et validée ; voir la mise à jour ci-dessous.

## Validation des tests de fusion à trois versions — 1er décembre 2026

Le workflow GitHub Actions `46636083016`, commit `c8feca521611f53560db1522ea91bb36995a462e`, est terminé avec succès.

Résultats vérifiés dans les journaux :
- **16 tests réussis** dans Firebase Firestore Emulator ;
- syntaxe de **2 blocs JavaScript inline** vérifiée ;
- les sept tests de fusion à trois versions passent : édition locale seule, édition distante seule, éditions divergentes, suppression locale, suppression distante, ajouts indépendants et ajouts simultanés avec le même ID.

Les avertissements `PERMISSION_DENIED` visibles dans les journaux sont les refus attendus par plusieurs tests négatifs des règles ; ils ne sont pas des échecs du workflow.

**Ce que cette validation prouve :** la suite de règles candidate fonctionne sur l'émulateur pour les scénarios couverts, et la fonction pure `krediThreeWayMergeDatabases()` extraite de `index.html` passe les cas de fusion ciblés.

**Ce qu'elle ne prouve pas :** le cycle réel de synchronisation Auth + listener Firestore + file transactionnelle `krediQueueCloudSave()` n'a pas encore été piloté par deux clients Emulator. Aucun test sur deux appareils physiques n'a été exécuté. La résolution des conflits n'a pas encore d'interface ; les lignes sans ID stable ne disposent pas d'une réplication fiable des suppressions.

Le workflow ne déploie pas les règles candidates vers Firebase de production. Aucune modification de données de production, aucun merge vers `main` et aucun déploiement n'ont été effectués.
