# COMPTIVA — Worker métier Cloudflare TEST isolé

## État du portage

Le Worker métier TEST est un point d'entrée séparé de l'API publique actuelle. Il utilise exclusivement Firestore du projet Firebase `comptiva-test` pour les données commerciales.

- Fichier d'entrée : `cloudflare-business-worker-test.mjs`.
- Configuration : `wrangler.business-test.toml`.
- Nom Worker prévu : `comptiva-business-test`.
- Aucun binding D1 : la base `comptiva-ads` reste réservée à l'API publicitaire existante.
- Le Worker refuse les configurations autres que `COMPTIVA_ENVIRONMENT=test` et `FIREBASE_PROJECT_ID=comptiva-test`.
- L'origine publique de production est refusée ; `COMPTIVA_ALLOWED_ORIGIN` doit désigner l'origine du front de test.
- Le contrôle automatisé du Worker expose 29 opérations activées, dont le déclencheur quotidien des rappels.

### Opérations portées dans le Worker TEST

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
22. Enregistrement d'une vente et mouvement de stock associé.
23. Transition d'une tâche patron-vendeur.
24. Tableau de bord patron multi-magasins.
25. Création d'un magasin dans une organisation.
26. Enregistrement d'un paiement de dette partagée entre magasins.
27. Traitement planifié des rappels d'abonnement.
28. Prévisualisation de migration des données historiques.
29. Exécution contrôlée et reprenable de la migration historique.

Le portage du code et les tests automatisés ne signifient pas que chaque opération a déjà été validée sur le vrai projet Firebase TEST. Les remboursements ne sont pas déclarés migrés dans cette liste.

## Vérifications automatisées

Sur le commit `1f87a700ab5c949d31167a52282eb34888b28c0f`, les contrôles automatisés ont validé 122 tests Cloudflare/Firebase avec 0 échec. La validation couvre aussi le refus d'une origine TEST absente, mal formée ou correspondant au site de production. Les deux audits npm (racine et `functions/`) ont chacun signalé 0 vulnérabilité. Le workflow patron-vendeur a également validé 32 tests d'intégration avec les émulateurs Firebase.

**Limite à retenir :** dans ce dernier passage CI, l'étape de connexion directe au vrai projet Firebase `comptiva-test` a été ignorée (skipped). La connexion réelle et la validation de toutes les opérations contre ce projet restent donc à effectuer ; les tests émulateurs ne les remplacent pas.

## Configuration Cloudflare requise avant tout déploiement TEST

1. Créer/configurer uniquement le Worker `comptiva-business-test` avec `wrangler.business-test.toml`.
2. Ajouter le secret `FIREBASE_SERVICE_ACCOUNT_JSON` depuis un compte de service dédié au projet Firebase TEST, avec les permissions minimales nécessaires.
3. Ajouter `FIREBASE_CURSOR_SECRET` (au moins 32 caractères aléatoires), uniquement dans les secrets du Worker TEST.
4. Définir `COMPTIVA_ALLOWED_ORIGIN` sur l'origine réelle du front de test ; ne pas utiliser le domaine GitHub Pages de production.
5. Vérifier que le compte de service appartient bien au projet `comptiva-test`.
6. Avant tout déploiement, vérifier les secrets et les permissions, puis exécuter les essais d'intégration sur des données de test isolées.

Ne jamais committer ces secrets ni les communiquer dans le chat. Le déploiement du Worker TEST doit être déclenché séparément et volontairement depuis la branche `test/cloudflare-firebase-foundation`, après configuration des secrets et de l'origine autorisée. Le workflow de déploiement de l'API publique reste limité à `main` et n'est pas utilisé pour le Worker TEST.

## Protection de la production

Le Worker de production `cloudflare-worker.js`, son fichier `wrangler.toml`, sa base D1, la branche `main` et les données Firestore de production ne sont pas modifiés par ce portage TEST. La PR 16 a été fusionnée uniquement dans `test/cloudflare-firebase-foundation` le 7 décembre 2026 ; aucun déploiement Cloudflare ni publication de COMPTIVA n'a été effectué.
