# Audit — Suppression, annulation et correction des opérations

Date : 30 novembre 2026  
Branche : `comptiva/monthly-stability-audit`  
Périmètre : `index.html` de l'application marchande

## Constat statique

La relecture des écrans et fonctions de rendu/enregistrement montre que les listes de clients, dettes, remboursements, ventes, produits, achats et dépenses affichent les données et leurs actions courantes (paiement, impression, partage de reçu, etc.).

Dans le fichier inspecté, je n'ai pas trouvé de fonction métier de suppression ou d'annulation pour ces enregistrements, ni de commande de suppression exposée dans les tableaux correspondants. Les fonctions de rendu des listes affichent les opérations sans action de suppression. Les écritures sont ajoutées aux tableaux locaux puis sauvegardées ; les ventes et achats modifient aussi le stock.

## Risque et limite

- Une opération erronée ne dispose pas, dans l'interface inspectée, d'un parcours contrôlé de correction ou d'annulation.
- Ajouter un simple bouton qui retire une ligne d'un tableau serait dangereux : une vente peut avoir diminué le stock, créé une dette et généré des paiements ultérieurs.
- Une suppression locale seule ne serait pas propagée de façon fiable entre appareils avec le mécanisme actuel de synchronisation par document complet.
- L'absence de bouton de suppression réduit les suppressions accidentelles depuis ces écrans, mais ne constitue pas un système complet de conservation ou de correction comptable.

## Correction à concevoir avant toute implémentation

1. Ne pas supprimer physiquement les opérations financières. Prévoir une annulation tracée (statut, motif, auteur, date et référence de l'opération d'origine).
2. Définir les règles de dépendance : vente à crédit, dette liée, remboursements déjà enregistrés et mouvements de stock.
3. Enregistrer l'annulation et ses contre-écritures de manière atomique côté serveur, avec une clé d'idempotence.
4. Propager les marqueurs d'annulation entre appareils afin qu'une ancienne copie ne fasse pas réapparaître une opération annulée.
5. Tester les cas de double clic, deux appareils simultanés, perte de réseau, reprise après échec et historique des reçus.

## Statut de vérification

- Relecture statique de `index.html` : effectuée.
- Tests navigateur, Firebase Emulator et appareils réels : non effectués.
- Règles Firestore actuellement publiées : non vérifiées depuis Firebase Console.
- Aucun code fonctionnel ni aucune donnée marchande n'ont été modifiés par cet audit.
- Ce constat ne prouve pas l'absence de fonctions de suppression dans un éventuel autre client ou service non inclus dans le fichier inspecté.

## Vérification complémentaire — confirmation de restauration et sauvegarde cloud

Relecture du code source `index.html` sur la branche d'audit, le 30 novembre 2026 :

- `saveDB()` écrit d'abord dans `localStorage`, puis appelle `krediQueueCloudSave()` sans attendre la confirmation de Firestore. Son retour `true` confirme donc l'enregistrement local, pas la sauvegarde cloud.
- Après restauration, le message affiché indique que la sauvegarde est « enregistrée sur cet appareil » et que la synchronisation cloud est « relancée ». Le code ne vérifie pas à cet endroit que Firestore a confirmé l'écriture.
- La file cloud conserve un marqueur local `comptiva_pending_{uid}` et affiche séparément l'état d'attente ou d'échec. C'est utile, mais cela ne remplace pas un accusé de réception lié à cette restauration précise.
- L'écriture Firestore reste un remplacement du document complet `users/{uid}/comptivaData/main` par `.set({db: ...})`. Elle ne fournit pas de contrôle de version atomique contre une écriture concurrente d'un autre appareil.

### Conséquence et correction requise

Le succès de la restauration locale ne doit jamais être présenté comme une restauration cloud confirmée. Il faut suivre un identifiant/version de restauration jusqu'à l'accusé de réception serveur, conserver l'état « en attente » ou « échec » en attendant, et empêcher qu'une ancienne écriture concurrente écrase silencieusement la restauration. La protection inter-appareils exige une stratégie versionnée/transactionnelle et des tests de concurrence Firebase Emulator avant activation.

### Limites

Cette vérification est statique. Aucun test Firebase Emulator, navigateur ou appareil réel n'a été exécuté. Aucun code fonctionnel n'a été modifié et aucune règle Firebase n'a été publiée.
