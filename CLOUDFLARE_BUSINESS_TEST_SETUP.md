# COMPTIVA — Worker métier Cloudflare TEST isolé

## Ce changement

Les données commerciales restent dans Firestore : **une base D1 métier distincte n'est pas nécessaire pour cette migration**. La base D1 `comptiva-ads` reste réservée à l'API publicitaire existante et n'est jamais réutilisée ici.

- Ajoute un point d'entrée Worker métier séparé de l'API publique actuelle.
- Utilise exclusivement le projet Firebase `comptiva-test`.
- N'a aucun binding D1 : la base `comptiva-ads` de l'API publique n'est jamais réutilisée.
- Refuse les appels provenant du domaine public de production.
- Expose les opérations déjà portées et testées :
  - soumission et validation manuelle des demandes de paiement, avec activation d'abonnement atomique et audit Créateur ;
  - présence vendeur ;
  - démarrage de l'essai de 14 jours côté serveur ;
  - attribution/retrait du droit multi-magasins par le Créateur avec journal d'audit ;
  - catalogue de vente ;
  - dettes ouvertes ;
  - transferts entrants ;
  - produits disponibles pour préparer un transfert (patron uniquement).
- Exige le secret Cloudflare `FIREBASE_SERVICE_ACCOUNT_JSON`, qui doit être créé dans l'environnement TEST uniquement. Ne jamais le committer ni le communiquer dans le chat.

## Configuration Cloudflare requise avant déploiement TEST

1. Créer un Worker nommé `comptiva-business-test` depuis `wrangler.business-test.toml`.
2. Ajouter le secret `FIREBASE_SERVICE_ACCOUNT_JSON` depuis un compte de service dédié au projet Firebase TEST, avec les permissions minimales nécessaires.
3. Ajouter `FIREBASE_CURSOR_SECRET` (au moins 32 caractères aléatoires), uniquement dans les secrets du Worker TEST.
4. Définir `COMPTIVA_ALLOWED_ORIGIN` sur l'origine de test réelle du front de test. Ne pas utiliser le domaine GitHub Pages de production.
5. Vérifier que le compte de service appartient bien au projet `comptiva-test`.
6. Déployer uniquement ce fichier Wrangler TEST après validation de la configuration.

## Limites fonctionnelles assumées

Les routes TEST de demande et de validation manuelle de paiement, la présence vendeur, le démarrage de l'essai et le droit multi-magasins sont portés et couverts par les tests automatisés. Elles ne sont pas encore validées contre le vrai projet Firebase TEST. Les ventes, remboursements, écritures de stock, commandes, droits multi-magasins, migration historique et rappels planifiés restent fermés jusqu'au portage de leurs transactions, contrôles d'accès, idempotence et tests négatifs.

Le Worker de production `cloudflare-worker.js`, son fichier `wrangler.toml`, sa base D1 et la branche `main` ne sont pas modifiés.
