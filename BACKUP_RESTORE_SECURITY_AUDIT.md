# COMPTIVA — Audit sauvegarde et restauration (contrôle de sécurité)

Date : 2026-11-30
Branche : `comptiva/monthly-stability-audit`

## Contrôles confirmés dans `index.html`

1. **Limite de taille** : export et import plafonnés à 25 Mo.
2. **Compte propriétaire** : une sauvegarde portant un UID différent est refusée pour un compte connecté.
3. **Mode invité** : une sauvegarde avec UID non vide ne peut pas être restaurée dans l'espace invité.
4. **Changement de session** : l'UID et la clé de stockage sont capturés au début de la lecture, puis revérifiés dans `FileReader.onload`. Si le compte a changé, la restauration est annulée.
5. **Format des données** : tables, lignes, identifiants, montants, méthodes de paiement, références et archives de récupération font l'objet de validations avant remplacement.
6. **Protection avant remplacement** : les données courantes sont archivées sous `comptiva_recovery_v1_{uid}_...` avant l'affectation du jeu restauré.
7. **Échec d'écriture locale** : si `saveDB()` échoue, l'ancien objet `db` est rétabli et l'opération signale l'échec.
8. **Nettoyage transactionnel des imports d'archives** : les clés d'archives importées pendant la restauration sont suivies et supprimées si une erreur survient avant la fin.
9. **Archives d'abonnement** : les archives ont un préfixe, un UID, un type et un horodatage contrôlés.

## Risque résiduel important

La restauration n'est pas une transaction distribuée avec Firebase. Après l'enregistrement local, `saveDB()` lance la synchronisation cloud en arrière-plan. Le message de succès signifie donc que la restauration est enregistrée sur cet appareil, pas que Firebase a confirmé la nouvelle version. Le code avertit que la prochaine synchronisation peut remplacer les données cloud du compte par le contenu du fichier restauré, mais il n'attend pas cette confirmation avant d'afficher le succès.

Les archives de récupération restent dans `localStorage` : elles ne sont pas une sauvegarde indépendante en cas de perte du téléphone, d'effacement du navigateur ou de panne du stockage.

Les validations statiques ne démontrent pas que toutes les combinaisons de fichiers malveillants, quota saturé, interruption réseau et changement de session fonctionnent correctement en navigateur réel.

## Résultat des contrôles statiques
- 9 contrôles de présence/chemin de code vérifiés.
- Aucun test de navigateur réel ni de synchronisation Firebase n'a été exécuté.
- Aucun changement fonctionnel n'a été fait dans cette étape : les protections existantes sont conservées et les risques restants sont documentés.

## Correction requise avant lancement
1. Afficher des états distincts « restauration locale terminée » et « restauration cloud confirmée ».
2. Ajouter un verrou de restauration qui empêche les autres modifications pendant l'opération.
3. Attendre la confirmation Firestore pour afficher la réussite cloud, avec reprise contrôlée si réseau indisponible.
4. Ajouter des tests automatisés de restauration même compte, mauvais UID, invité, JSON corrompu, quota local saturé, archive dupliquée, échec Firestore et changement de session.
5. Garder une copie exportée hors de l'appareil : une archive locale ne protège pas contre la perte du téléphone.

## Conclusion
Le contrôle de compte et l'archive locale avant remplacement sont bien présents. La restauration locale dispose de plusieurs garde-fous, mais la restauration cloud et les scénarios réels restent **non validés**. Ne pas présenter la restauration comme une sauvegarde cloud confirmée.


## Rectification après relecture du code — 30 novembre 2026

La recommandation précédente « ajouter un verrou de restauration » est dépassée et doit être retirée : le code actuel contient déjà le verrou `krediRestoreInProgress`.

Contrôles supplémentaires effectués dans `index.html` :
- Le verrou est activé avant les changements de données et libéré à la fin ou dans le chemin d'erreur.
- Une deuxième restauration est rejetée.
- Une restauration est refusée si une sauvegarde Firebase est déjà en cours (`krediSaveInFlight`).
- Le listener `onSnapshot` met les instantanés cloud en attente pendant la restauration.
- `krediQueueCloudSave()` n'envoie rien tant que le verrou de restauration est actif.

La recommandation 2 de la section « Correction requise avant lancement » est donc satisfaite statiquement et ne doit plus être comptée comme une lacune. Les autres limites restent : absence de confirmation cloud avant le message de réussite locale, absence de tests navigateur/émulateur, et archives de récupération uniquement locales.

**Portée de cette rectification :** relecture statique du code sur la branche audit ; aucun test Firebase ni test sur appareil réel n'a été exécuté. Aucune modification du code fonctionnel, aucune publication et aucun déploiement.
