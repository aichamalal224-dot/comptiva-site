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
