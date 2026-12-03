# Audit COMPTIVA — sauvegarde et restauration

Date : 30 novembre 2026  
Branche : `comptiva/monthly-stability-audit`

## Risque identifié

Avant la correction, `restoreData()` demandait une confirmation et avertissait que la sauvegarde importée remplacerait les données locales et, après synchronisation, les données cloud. Mais le code ne créait pas de copie automatique du registre actuellement présent avant de remplacer `db`. La protection dépendait donc d'une sauvegarde exportée manuellement par l'utilisateur.

## Correction appliquée

Dans `index.html`, juste avant le remplacement du registre :

- création d'une archive locale horodatée sous le préfixe `comptiva_recovery_v1_{uid}_` ;
- contenu conservé dans le format de récupération déjà reconnu par `backupData()` : application, type, UID, magasin, date ISO et données brutes JSON ;
- ajout de cette archive à `importedRecoveryKeys`, afin qu'elle soit intégrée aux prochaines sauvegardes exportées ;
- l'écriture de l'archive se produit avant l'affectation du registre restauré. Si le stockage local refuse l'écriture, l'exception interrompt la restauration avant le remplacement des données.

Commit code : `eb0bada788ce7700fe98ad041bc687201bf9ba3a`.

## Tests ciblés

1. Archive écrite avant le remplacement de `db` — réussi.
2. Archive ajoutée à la liste de récupération exportable — réussi.
3. Format compatible avec le validateur de récupération existant — réussi.
4. Contenu JSON archivé restitué à l'identique — réussi.
5. Clé conforme au préfixe et au suffixe attendus — réussi.

Résultat : 5/5 contrôles ciblés.

## Limites restantes

- Ces tests contrôlent le code et le format ; ils ne remplacent pas un test de restauration complet dans un navigateur réel.
- L'archive est locale à l'appareil. Elle ne constitue pas une sauvegarde cloud indépendante.
- La restauration déclenche toujours la file de synchronisation habituelle ; la résolution des conflits multi-appareils reste non validée.
- Une sauvegarde externe régulière reste recommandée, notamment avant une restauration.

**Décision : amélioration locale appliquée et contrôles ciblés réussis.** La protection globale backup/restore n'est pas encore validée en production tant que le parcours navigateur, le quota de stockage et la synchronisation Firebase n'ont pas été testés sur appareils réels.

Aucune modification de `main`, aucun déploiement et aucune modification des règles Firebase actives.
