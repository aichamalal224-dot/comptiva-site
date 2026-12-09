# COMPTIVA — Worker métier Cloudflare TEST isolé

## État actuel sur la branche de fondation TEST

Le Worker métier TEST est un point d'entrée séparé de l'API publique actuelle. Il utilise exclusivement Firestore du projet Firebase `comptiva-test` pour les données commerciales.

- Fichier d'entrée : `cloudflare-business-worker-test.mjs`.
- Configuration : `wrangler.business-test.toml`.
- Nom Worker : `comptiva-business-test`.
- Aucun binding D1 : la base `comptiva-ads` reste réservée à l'API publicitaire existante.
- Le Worker refuse les configurations autres que `COMPTIVA_ENVIRONMENT=test` et `FIREBASE_PROJECT_ID=comptiva-test`.
- Le compte de service est validé au démarrage : type service_account, projet `comptiva-test`, domaine du compte de service TEST et clé privée PEM.
- L'origine publique de production est refusée ; `COMPTIVA_ALLOWED_ORIGIN` doit être l'origine HTTPS du frontend TEST.
- **Les 30 opérations métier sont présentes, importées et déclarées dans le Worker de la branche `test/cloudflare-firebase-foundation`.**
- Le contrôle du workflow de déploiement exige exactement 30 opérations dans `/health`. Les 21 opérations déclarées dans l'ancienne PR #15 correspondaient à un état antérieur et ne décrivent plus la branche de fondation.

## Inventaire des 30 opérations raccordées

1. Catalogue de vente.
2. Dettes ouvertes.
3. Transferts entrants.
4. Produits disponibles pour préparer un transfert.
5. Présence vendeur.
6. Soumission d'une demande de paiement commerçant.
7. Validation manuelle d'une demande de paiement et activation contrôlée.
8. Démarrage serveur de l'essai de 14 jours.
9. Attribution/retrait du droit multi-magasins par le Créateur.
10. Liste des demandes de paiement.
11. Envoi d'un message au support.
12. Liste des tickets support.
13. Lecture d'une conversation support.
14. Lecture des tâches patron-vendeur du vendeur.
15. Création d'une tâche patron-vendeur.
16. Création d'une commande fournisseur.
17. Transition d'une commande fournisseur.
18. Réception d'une commande fournisseur.
19. Création d'un transfert de stock.
20. Expédition d'un transfert de stock.
21. Réception d'un transfert de stock.
22. Enregistrement d'une vente avec mise à jour atomique du stock et registre.
23. Transition d'une tâche patron-vendeur.
24. Tableau de bord patron multi-magasins.
25. Création contrôlée d'un magasin dans une organisation.
26. Enregistrement d'un paiement de dette partagé entre magasins.
27. Traitement planifié des rappels d'abonnement.
28. Prévisualisation en lecture seule de la migration historique.
29. Exécution contrôlée et reprenable de la migration historique.\n30. Lecture publique et sécurisée des coordonnées Orange Money et MTN MoMo du Worker TEST.

Le remboursement partagé et les opérations financières/stock utilisent leurs contrôles de permission, transactions et mécanismes d'idempotence dédiés. Les tests automatisés valident les comportements couverts ; le déploiement réel du Worker reste à confirmer séparément.

## Vérifications déjà confirmées

- Les workflows de la branche de fondation ont validé 127 tests automatisés avec 0 échec sur le commit testé.
- Les audits npm racine et `functions/` ont chacun relevé 0 vulnérabilité sur le dernier workflow terminé.
- L'intégration réelle Firebase TEST a confirmé l'authentification de service, l'écriture et la lecture Firestore ; le document temporaire a ensuite été supprimé.
- Ces validations ne signifient pas que le Worker Cloudflare a déjà été déployé : le déploiement TEST et la réponse réelle de `/health` restent à exécuter.

## Configuration Cloudflare requise avant déploiement TEST

Secrets GitHub Actions requis :
- `CLOUDFLARE_API_TOKEN`
- `CLOUDFLARE_ACCOUNT_ID`
- `FIREBASE_SERVICE_ACCOUNT_JSON` ou `FIREBASE_SERVICE_ACCOUNT_COMPTIVA_TEST` : compte de service du projet `comptiva-test` uniquement.
- `FIREBASE_CURSOR_SECRET` : au moins 32 caractères aléatoires.

Variable GitHub Actions requise :
- `COMPTIVA_TEST_ALLOWED_ORIGIN` : origine HTTPS du frontend TEST, jamais le domaine GitHub Pages public.

Le workflow manuel crée d'abord le Worker, configure ensuite les trois secrets du Worker, puis vérifie réellement `/health` et exige `environment=test` ainsi que les 30 opérations. Le workflow de déploiement doit être lancé uniquement depuis `test/cloudflare-firebase-foundation`.

Ne jamais committer ces secrets ni les communiquer dans le chat. Le workflow de déploiement de l'API publique reste indépendant et n'est pas utilisé pour le Worker TEST.

## Protection de la production

Le Worker de production `cloudflare-worker.js`, son fichier `wrangler.toml`, sa base D1, la branche `main` et les données Firestore de production ne sont pas modifiés par ce portage TEST. Aucune publication générale n'est effectuée par ces corrections.
