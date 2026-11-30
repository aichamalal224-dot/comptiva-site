# COMPTIVA — Audit sauvegarde en cas de données locales illisibles

Date : 30 novembre 2026  
Branche : `comptiva/monthly-stability-audit`

## Défaut confirmé dans le parcours réel

Dans `index.html`, `loadDB()` retourne une base vide de secours lorsque la lecture de `localStorage` échoue ou lorsque le JSON est illisible. Dans ces cas, elle positionne `krediRecoveryBlocked = true` afin que `saveDB()` refuse les écritures et protège le contenu local existant.

La fonction `backupData()`, appelée par le bouton « Sauvegarder les données », ne contrôle toutefois pas `krediRecoveryBlocked`. Elle construit son fichier à partir de `db`. Or, après une erreur de lecture, `db` peut être cette base vide de secours. Le bouton peut donc télécharger un fichier JSON apparemment réussi, mais ne contenant pas les données locales devenues illisibles. Les copies de récupération déjà présentes sont exportées séparément, mais elles ne garantissent pas que le contenu brut actuellement illisible soit récupérable.

## Risque utilisateur

Un commerçant qui constate un problème de données et clique sur « Sauvegarder les données » peut croire qu'il a sécurisé son commerce alors que le fichier téléchargé ne contient qu'une base vide. C'est particulièrement dangereux avant un changement d'appareil ou une tentative de restauration.

## Correction requise

1. Au début de `backupData()`, refuser explicitement la sauvegarde standard si `krediRecoveryBlocked` est vrai.
2. Afficher un message clair indiquant que la sauvegarde ne peut pas être certifiée et qu'il ne faut ni effacer les données du navigateur ni changer d'appareil.
3. Proposer séparément un export de récupération brut uniquement si la source locale illisible peut être lue sans la modifier ; ne jamais remplacer le contenu original par une base vide.
4. Ajouter un test qui simule une lecture locale illisible, vérifie que le drapeau de protection est activé et que le téléchargement standard n'est pas déclenché.

## Statut de cette passe

- Défaut confirmé par lecture de `loadDB()`, `saveDB()` et `backupData()`.
- Aucun fichier de sauvegarde commerçant n'a été lu, modifié ou créé.
- Aucune correction dans `index.html` n'a été appliquée : le fichier dépasse la limite de lecture fiable du connecteur GitHub observée sur cette branche. Une réécriture à partir d'un contenu tronqué risquerait de supprimer une partie de l'application.
- Aucune fusion, publication ou mise en production.

**Priorité : élevée.** Le bouton de sauvegarde ne doit pas présenter une base vide de secours comme une sauvegarde réussie lorsque la protection de récupération est active.
