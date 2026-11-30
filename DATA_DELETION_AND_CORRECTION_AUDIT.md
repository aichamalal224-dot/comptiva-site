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
