# COMPTIVA — Audit sauvegarde en cas de données locales illisibles

Date : 30 novembre 2026  
Branche : `comptiva/monthly-stability-audit`

## Défaut confirmé

Lorsque `loadDB()` ne peut pas lire les données locales ou détecte un JSON invalide, l'application active `krediRecoveryBlocked` et retourne une base de secours vide. `saveDB()` refuse alors les écritures, mais l'ancienne version de `backupData()` ne vérifiait pas ce verrou : elle pouvait télécharger une sauvegarde construite à partir de cette base vide.

## Correction appliquée

Dans `index.html`, `backupData()` vérifie maintenant `krediRecoveryBlocked` avant de lire les registres et de construire le fichier. Si la protection de récupération est active, la sauvegarde standard est interrompue avec un avertissement explicite : ne pas vider le navigateur ni changer d'appareil.

La correction ne supprime, ne remplace et ne réinitialise aucune donnée locale.

## Vérification

- Le fichier complet a été relu depuis la branche avant modification.
- Le changement a été appliqué à la branche `comptiva/monthly-stability-audit`.
- Relecture après commit : garde présente exactement une fois au début de `backupData()`.
- Aucun test navigateur simulant une corruption localStorage n'a été exécuté ; le comportement reste à valider sur téléphone et ordinateur.
- Aucune fusion, publication ou mise en production.

## Statut

- Défaut : confirmé.
- Correction de code : appliquée sur la branche d'audit.
- Vérification statique par relecture : réussie.
- Test réel navigateur : à faire.
