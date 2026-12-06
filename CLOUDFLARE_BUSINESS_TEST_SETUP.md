# COMPTIVA — Worker métier Cloudflare TEST isolé

## Ce changement

- Ajoute un point d'entrée Worker métier séparé de l'API publique actuelle.
- Utilise exclusivement le projet Firebase `comptiva-test`.
- N'a aucun binding D1 : la base `comptiva-ads` de l'API publique n'est jamais réutilisée.
- Refuse les appels provenant du domaine public de production.
- Expose uniquement les quatre opérations de lecture déjà implémentées et testées :
  - catalogue de vente ;
  - dettes ouvertes ;
  - transferts entrants ;
  - produits disponibles pour préparer un transfert (patron uniquement).
- Exige le secret Cloudflare `FIREBASE_SERVICE_ACCOUNT_JSON`, qui doit être créé dans l'environnement TEST uniquement. Ne jamais le committer ni le communiquer dans le chat.

## Configuration Cloudflare requise avant déploiement TEST

1. Créer un Worker nommé `comptiva-business-test` depuis `wrangler.business-test.toml`.
2. Ajouter le secret `FIREBASE_SERVICE_ACCOUNT_JSON` depuis un compte de service dédié au projet Firebase TEST, avec les permissions minimales nécessaires.
3. Définir `COMPTIVA_ALLOWED_ORIGIN` sur l'origine de test réelle du front de test. Ne pas utiliser le domaine GitHub Pages de production.
4. Vérifier que le compte de service appartient bien au projet `comptiva-test`.
5. Déployer uniquement ce fichier Wrangler TEST après validation de la configuration.

## Limites fonctionnelles assumées

Les opérations d'écriture, paiements/abonnements, actions Créateur, migration historique et tâche planifiée restent volontairement fermées. Elles ne doivent pas être activées avant portage de toutes les transactions, contrôles d'accès, idempotence et tests négatifs correspondants.

Le Worker de production `cloudflare-worker.js`, son fichier `wrangler.toml`, sa base D1 et la branche `main` ne sont pas modifiés.
