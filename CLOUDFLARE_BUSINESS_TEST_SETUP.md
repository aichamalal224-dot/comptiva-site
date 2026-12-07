# COMPTIVA — Worker métier Cloudflare TEST isolé

## Architecture et périmètre

Les données commerciales restent dans Firestore. Aucune base D1 métier n'est créée ou réutilisée. La base D1 `comptiva-ads` reste réservée à l'API publique existante.

- Entrée Worker séparée de `cloudflare-worker.js`.
- Projet Firebase autorisé : `comptiva-test` uniquement.
- Aucun binding D1 et aucune route de production.
- Le domaine GitHub Pages public est refusé comme origine.
- Le secret `FIREBASE_SERVICE_ACCOUNT_JSON` doit provenir d'un compte de service dédié au projet TEST. Ne jamais le committer ni le communiquer dans le chat.
- Le Worker exige aussi `FIREBASE_CURSOR_SECRET` (au moins 32 caractères) et une origine HTTPS de test configurée.

## Fonctions actuellement exposées : 22 sur 29

1. Catalogue de vente.
2. Dettes ouvertes.
3. Transferts entrants.
4. Produits disponibles pour préparer un transfert (patron uniquement).
5. Présence vendeur.
6. Soumission d'une demande de paiement.
7. Validation ou refus manuel par le Créateur, avec activation atomique et audit.
8. Démarrage serveur de l'essai de 14 jours.
9. Attribution/retrait du droit multi-magasins par le Créateur, avec audit.
10. Liste des demandes de paiement.
11. Envoi de messages d'assistance.
12. Liste des tickets d'assistance.
13. Lecture d'une conversation d'assistance.
14. Lecture des tâches patron-vendeur attribuées.
15. Création d'une tâche par le patron.
16. Création d'une commande fournisseur.
17. Transition de statut d'une commande fournisseur.
18. Réception partielle ou complète d'une commande fournisseur, avec écritures atomiques de stock, achat, mouvement, reçu et audit.
19. Création d'un transfert de stock.
20. Expédition d'un transfert, avec déduction atomique du stock source.
21. Réception partielle ou complète d'un transfert, avec ajout atomique du stock accepté.
22. Enregistrement d'une vente, avec déduction atomique du stock, écriture de vente, mouvement et idempotence.

## Fonctions restantes : 7 sur 29

- Paiement et remboursement des dettes.
- Création d'un magasin.
- Transitions des tâches patron-vendeur (acceptation, refus et clôture).
- Tableau de bord patron.
- Migration historique.
- Rappels planifiés.

Les fonctions restantes restent fermées jusqu'à leur portage avec contrôles d'accès, invariants métier, transactions, idempotence et tests négatifs.

## Déploiement TEST — prérequis, pas encore validé

1. Créer le Worker distinct `comptiva-business-test` à partir de `wrangler.business-test.toml`.
2. Configurer `FIREBASE_SERVICE_ACCOUNT_JSON` avec un compte de service du seul projet `comptiva-test` et les permissions minimales.
3. Configurer `FIREBASE_CURSOR_SECRET` uniquement dans les secrets du Worker TEST.
4. Définir `COMPTIVA_ALLOWED_ORIGIN` sur l'origine HTTPS réelle du frontend TEST, sans chemin. Ne pas utiliser GitHub Pages public.
5. Vérifier la configuration et la réponse `/health` depuis l'origine TEST.
6. Exécuter les contrôles d'intégration réels Firebase TEST et Cloudflare TEST avant de déclarer le Worker validé.

Les tests unitaires ne prouvent pas à eux seuls que le Worker est déployé ni qu'il communique correctement avec Firebase TEST réel.

## Protection de la production

La branche `main`, le Worker public `comptiva-public-api`, `cloudflare-worker.js`, `wrangler.toml`, la base D1 publique et les données Firestore de production ne doivent pas être modifiés dans ce chantier TEST. Aucune fusion ni publication n'est autorisée par cette PR.
