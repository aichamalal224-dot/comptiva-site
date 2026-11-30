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

### C. Écriture du document complet sans contrôle de version

La sauvegarde remplace le document `users/{uid}/comptivaData/main` par un snapshot complet avec `.set()`. Il n'y a pas de transaction ni de contrôle de version serveur qui refuse une écriture fondée sur une ancienne version. Deux appareils peuvent donc encore écraser des modifications concurrentes, notamment pour des lignes portant le même identifiant.

### D. Snapshot reçu pendant une sauvegarde en cours

Le callback `onSnapshot` ne suspend pas l'application du snapshot lorsque `krediSaveInFlight` vaut déjà `true`. La file d'écriture empêche une deuxième sauvegarde simultanée, mais cela ne bloque pas l'application locale du snapshot reçu pendant la première écriture. Le comportement doit être reproduit sous Firebase Emulator avec deux sessions et des modifications concurrentes avant de choisir une correction sûre.

## Tests

- Relecture statique des validations locale, distante et après fusion : effectuée.
- Relecture statique du choix de conflit et de l'absence de tombstones : effectuée.
- Relecture statique de l'écriture complète sans transaction/version : effectuée.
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

Les garde-fous de validation avant et après fusion sont présents dans le code actuel. La synchronisation multi-appareils n'est toutefois pas sûre pour la production tant que les suppressions, conflits, écritures concurrentes et le cas du snapshot pendant une sauvegarde ne sont pas traités et testés.

Aucune donnée de production n'a été modifiée. Aucun merge ni déploiement n'a été effectué.
