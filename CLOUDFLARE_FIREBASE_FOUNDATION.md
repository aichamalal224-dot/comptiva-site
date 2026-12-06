# COMPTIVA — Socle Cloudflare / Firebase (branche de test)

Cette branche prépare et vérifie les briques techniques isolément. Elle contient des modifications de code et de règles Firestore propres à la branche de test, notamment la reconnaissance du compte Créateur vérifié. Ces changements ne sont ni fusionnés ni déployés : le Worker actif, la version publiée et les données Firestore réelles restent inchangés.

## Fichiers
- `cloudflare-firebase.mjs`: vérification cryptographique des Firebase ID tokens, échange OAuth du compte de service et transport REST pour les documents Firestore.
- `tests/cloudflare-firebase.test.mjs`: tests unitaires avec une clé RSA de test générée localement, y compris les refus de chemins et de masques PATCH invalides.
- `tests/cloudflare-worker-config.test.js`: vérification cryptographique du compte Créateur avec des jetons de test valides, non vérifiés, expirés et mal formés.
- `functions/creator-auth.js`: règle d'identité partagée par les fonctions Cloud Functions.
- `functions/creator-auth.test.js`: tests unitaires des UID historiques, de l'adresse exacte vérifiée, des adresses non vérifiées et des identités incomplètes.
- `tests/patron-tasks.integration.test.js`: intégration émulateur pour l'accès Créateur par adresse vérifiée, l'isolation des boutiques, les abonnements expirés, les commandes et l'assistance.

## Secrets requis plus tard (NE PAS ajouter au dépôt)
- `FIREBASE_PROJECT_ID`: identifiant du projet de test.
- `FIREBASE_SERVICE_ACCOUNT_JSON`: JSON d'un compte de service dédié, enregistré uniquement comme secret Cloudflare Worker.

Le compte de service devra être dédié à COMPTIVA TEST et disposer uniquement des autorisations nécessaires. Ne jamais réutiliser un compte de production pour les tests. Ne jamais transmettre son JSON dans une conversation.

## Garanties et limites
- Le jeton Firebase est vérifié avec la clé publique Secure Token Google (RS256), audience, émetteur, UID, expiration, date d'émission et date d'authentification.
- Le jeton OAuth Google est de courte durée et conservé en mémoire dans l'isolate Worker.
- Le chemin Firestore est limité à un chemin de document, et seules GET, PATCH et DELETE sont exposées par ce premier transport. Les PATCH exigent un masque de champs explicite pour éviter le remplacement accidentel du document entier.
- **Ce transport ne remplace pas l'autorisation métier.** Le code appelant doit vérifier l'UID, le propriétaire, le rôle vendeur, l'affectation magasin, l'abonnement et l'idempotence avant chaque opération. Le compte de service contourne les Firestore Security Rules.
- Aucune opération Firestore n'est exécutée par les tests actuels. Aucun secret ni donnée réelle n'est inclus.

## Prochaines étapes
1. Exécuter les tests dans CI.
2. Ajouter des tests de refus pour les rôles, abonnements, magasins et limites de tenant.
3. Définir les autorisations IAM minimales du compte de service de test.
4. Intégrer le socle dans un Worker de test séparé, puis migrer un premier callable de test. Ne basculer l'application qu'après validation.
