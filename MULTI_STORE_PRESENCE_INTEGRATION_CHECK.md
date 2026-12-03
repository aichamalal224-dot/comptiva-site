# COMPTIVA — contrôle d'intégration de la présence vendeur

Date : 30 novembre 2026  
Branche : `comptiva/monthly-stability-audit`

## Vérification effectuée
- `multi-store-model.js` expose `projectOwnerSellerPresence` (lignes 829–880).
- La fonction réserve la vue au propriétaire actif de l'organisation et à un vendeur actif de cette organisation.
- Un heartbeat serveur de moins de 120 secondes produit « Connecté ».
- Une déconnexion explicite et horodatée produit « Déconnecté ».
- Un heartbeat absent ou périmé produit « Connexion non confirmée » ; ce choix est correct, car une perte réseau ne prouve pas une déconnexion volontaire.
- Le modèle renvoie aussi les magasins affectés et le dernier passage connu.

## Défaut d'intégration confirmé
Dans `index.html`, `multi-store-model.js` est chargé, mais aucune utilisation opérationnelle de `projectOwnerSellerPresence`, aucun producteur de heartbeat, aucun abonnement temps réel à la présence et aucun écran patron de présence n'ont été trouvés dans la recherche ciblée.

Conséquence : la logique de calcul de présence existe dans le prototype, mais l'application ne peut pas encore afficher de manière réelle « vendeur connecté/déconnecté ». Il ne faut pas présenter cette fonctionnalité comme livrée.

## Correction à réaliser côté production
L'intégration doit inclure, avant affichage :
1. un heartbeat émis par une session vendeur authentifiée et écrit par une fonction de confiance avec l'heure serveur ;
2. une validation serveur de l'UID, de l'adhésion active et de l'affectation boutique ;
3. une déconnexion explicite enregistrée côté serveur, sans traiter une simple perte réseau comme une déconnexion certaine ;
4. une lecture limitée au patron de la même organisation ;
5. un affichage patron des états « Connecté », « Déconnecté », « Connexion non confirmée » et « Présence inconnue » ;
6. des tests sur vendeur suspendu, mauvais patron, mauvaise organisation, heartbeat ancien/futur et déconnexion répétée.

## Pourquoi aucun patch UI n'a été appliqué
Ajouter seulement une étiquette dans `index.html` ou écrire le heartbeat directement depuis le navigateur donnerait une présence non fiable et pourrait permettre à un client de falsifier son état. Les règles Firestore actives et le backend de confiance ne sont pas disponibles/confirmés dans le dépôt examiné. Le patch sûr doit donc être conçu avec le backend et les règles, pas simulé dans l'interface.

## Résultat
- Contrat de présence du prototype : vérifié.
- Calcul « connecté / déconnecté / non confirmé » : présent.
- Heartbeat réel serveur : absent/non démontré.
- Intégration dans l'application principale : absente.
- Tests Firebase et multi-appareils : non exécutés.
- Code de production, déploiement et publication : inchangés.
