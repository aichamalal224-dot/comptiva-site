# COMPTIVA — Tests de régression : snapshot reçu pendant une sauvegarde

## Périmètre
Branche : `comptiva/monthly-stability-audit`
Fichier audité : `index.html`
Objet : interaction entre le listener Firestore `onSnapshot` et `krediQueueCloudSave()`.

Ce document décrit des tests à exécuter. Il ne prétend pas qu'ils ont été exécutés.

## Constat statique
- Le listener valide les bases locale, distante et fusionnée.
- Il applique ensuite le résultat fusionné à `db` et au stockage local.
- Le listener ne met pas explicitement en attente un snapshot lorsqu'une sauvegarde est déjà en cours (`krediSaveInFlight`).
- La file d'écriture utilise un `.set()` du document complet.
- Si une modification locale survient pendant l'écriture, la comparaison du payload après l'écriture maintient le marqueur local et programme une nouvelle sauvegarde.
- Ce mécanisme ne constitue pas un contrôle de concurrence serveur entre appareils.

## Scénarios de régression requis

### S1 — Snapshot distant pendant une écriture locale
1. Établir une session Firebase avec une base initiale connue.
2. Sur l'appareil A, démarrer une sauvegarde et suspendre sa résolution dans un faux adaptateur Firestore.
3. Avant la résolution, injecter un snapshot distant modifiant un autre enregistrement.
4. Vérifier qu'aucune modification locale en attente n'est perdue et que le snapshot est traité dans un ordre déterministe.
5. Vérifier que le marqueur de synchronisation reste présent jusqu'à confirmation de la dernière écriture.

### S2 — Modification locale pendant l'écriture
1. Démarrer l'écriture du payload P1.
2. Modifier la base pour produire P2 avant la résolution de P1.
3. Résoudre P1.
4. Vérifier que P2 est ensuite envoyé et que le marqueur n'est supprimé qu'après confirmation de P2.

### S3 — Snapshot d'écho de sa propre écriture
1. Démarrer P1.
2. Émettre le snapshot correspondant à P1 avant que la promesse d'écriture soit résolue.
3. Vérifier que le traitement ne remplace pas une modification locale plus récente et ne lance pas une boucle d'écritures.

### S4 — Deux appareils, modifications concurrentes
1. A et B lisent la même version initiale.
2. A modifie un client ; B modifie une vente distincte.
3. Envoyer les deux sauvegardes dans des ordres contrôlés.
4. Vérifier que les deux modifications sont conservées sur le serveur et les deux clients.

### S5 — Suppression concurrente
1. A supprime un enregistrement pendant que B conserve une copie ancienne.
2. Synchroniser les deux appareils dans les deux ordres possibles.
3. Vérifier que l'enregistrement supprimé ne réapparaît pas. Ce test nécessite un journal de suppression/tombstone ; la fusion actuelle par union d'identifiants ne suffit pas.

## Critères d'acceptation
- Aucun enregistrement local confirmé n'est perdu.
- Aucune suppression confirmée ne réapparaît.
- Les écritures concurrentes sont arbitrées par une stratégie serveur versionnée/transactionnelle, et non par un simple `.set()` du document complet.
- Le marqueur local n'est effacé qu'après confirmation de la version la plus récente.
- Les scénarios sont exécutés avec Firebase Emulator ou un environnement de test isolé avant toute modification des règles ou données de production.

## Statut
- Inspection statique du code : effectuée.
- Tests S1 à S5 : non exécutés.
- Correctif de synchronisation : non appliqué.
- Firebase Emulator / tests multi-appareils réels : non disponibles dans ce dépôt à la date de cet audit.
- Production et branche `main` : non modifiées.
