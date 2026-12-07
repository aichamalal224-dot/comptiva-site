# COMPTIVA — Worker métier Cloudflare TEST isolé

## État du portage

Le Worker métier TEST est un point d'entrée séparé de l'API publique actuelle. Il utilise exclusivement Firestore du projet Firebase `comptiva-test` pour les données commerciales.

- Fichier d'entrée : `cloudflare-business-worker-test.mjs`.
- Configuration : `wrangler.business-test.toml`.
- Nom Worker prévu : `comptiva-business-test`.
- Aucun binding D1 : la base `comptiva-ads` reste réservée à l'API publicitaire existante.
- Le Worker refuse les configurations autres que `COMPTIVA_ENVIRONMENT=test` et `FIREBASE_PROJECT_ID=comptiva-test`.
- Le compte de service JSON est analysé au démarrage : `type=service_account`, `project_id=comptiva-test`, adresse de compte de service valide et clé privée PEM requise. Un compte de service de production ou un JSON mal formé provoque un refus de service.
- L'origine publique de production est refusée ; `COMPTIVA_ALLOWED_ORIGIN` doit désigner l'origine HTTPS du front de test.
- Inventaire de référence : 29 fonctions Firebase au total ; la PR Worker porte actuellement 18/29 fonctions et déclare 21 points d'accès HTTP dans `/health`. Les points d'accès ne sont pas équivalents au nombre de fonctions Firebase.
- Le contrôle de déploiement vérifie exactement les 21 points d'accès actuellement déclarés. Il ne présente pas les 29 fonctions comme déjà migrées.

### Opérations portées dans le Worker TEST

Les 21 points d'accès actuellement déclarés sont :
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

Les fonctions non encore portées restent désactivées : enregistrement de vente, transition de tâche patron-vendeur, tableau de bord patron multi-magasins, création de magasin, paiement de dette partagée, rappels planifiés et migration historique (prévisualisation et exécution).

Le portage du code et les tests automatisés ne signifient pas que chaque opération a déjà été validée sur le vrai projet Firebase TEST. Les remboursements ne sont pas déclarés migrés dans cette liste.

## Vérifications automatisées

Sur le commit `26e06c76e2089e9496d8ef2d826b93719242f55c`, le contrôle Cloudflare/Firebase a validé 127 tests avec 0 échec. Les audits npm racine et `functions/` ont chacun signalé 0 vulnérabilité. Les contrôles PWA, Firestore et patron-vendeur ont également été exécutés dans les workflows de la PR de test.

**Blocage réel restant :** le contrôle d'intégration direct Firebase TEST a été lancé sur le push, mais a échoué avant toute requête Firestore car le secret GitHub `FIREBASE_SERVICE_ACCOUNT_JSON` était absent (valeur vide). Aucun document de test n'a donc été écrit. Dès que ce secret dédié à `comptiva-test` sera enregistré, le contrôle fera une écriture, une lecture et une suppression d'un document temporaire. Les tests émulateurs ne remplacent pas cette validation réelle.

## Configuration Cloudflare requise avant tout déploiement TEST

Secrets GitHub Actions requis :
- `CLOUDFLARE_API_TOKEN`
- `CLOUDFLARE_ACCOUNT_ID`
- `FIREBASE_SERVICE_ACCOUNT_JSON` (nom recommandé) ou l'ancien nom `FIREBASE_SERVICE_ACCOUNT_COMPTIVA_TEST` : compte de service du projet `comptiva-test` uniquement. Les workflows acceptent les deux noms, avec priorité au nom recommandé.
- `FIREBASE_CURSOR_SECRET` : au moins 32 caractères aléatoires.

Variable GitHub Actions requise :
- `COMPTIVA_TEST_ALLOWED_ORIGIN` : origine HTTPS du frontend TEST, jamais le domaine GitHub Pages public.

Le workflow manuel crée d'abord le Worker (nécessaire avant l'ajout de secrets), configure ensuite les trois secrets du Worker, puis vérifie réellement `/health` et exige `environment=test` ainsi que les 21 points d'accès actuellement déclarés. Le workflow de tests réutilise ce secret pour l'intégration directe Firestore ; les deux noms sont acceptés pour éviter une nouvelle saisie si l'ancien secret existe déjà.

Ne jamais committer ces secrets ni les communiquer dans le chat. Déclencher le workflow uniquement depuis `test/cloudflare-firebase-foundation`. Le workflow de déploiement de l'API publique reste indépendant et n'est pas utilisé pour le Worker TEST.

## Protection de la production

Le Worker de production `cloudflare-worker.js`, son fichier `wrangler.toml`, sa base D1, la branche `main` et les données Firestore de production ne sont pas modifiés par ce portage TEST. La PR 16 a été fusionnée uniquement dans `test/cloudflare-firebase-foundation` le 7 décembre 2026 ; aucun déploiement Cloudflare ni publication de COMPTIVA n'a été effectué.
