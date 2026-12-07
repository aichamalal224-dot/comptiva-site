# COMPTIVA — Socle Cloudflare / Firebase (branche de test)

Cette branche prépare et vérifie les briques techniques isolément. Elle contient des modifications de code et de règles Firestore propres à la branche de test, notamment la reconnaissance du compte Créateur vérifié. Ces changements ne sont ni fusionnés ni déployés : le Worker actif, la version publiée et les données Firestore réelles restent inchangés.

## Fichiers
- `cloudflare-firebase.mjs`: vérification cryptographique des Firebase ID tokens, échange OAuth du compte de service, transport documentaire GET/PATCH/DELETE, requêtes de collections bornées (filtre simple, tri, limite) et primitives REST pour ouvrir une transaction, lire dans cette transaction et committer atomiquement des créations/mises à jour/suppressions.
- `cloudflare-authorization.mjs`: contrôles serveur exigeant le principal authentifié retourné par la vérification Firebase, vérifiant la concordance UID/subject, bloquant l'identité Créateur vérifiée dans l'espace commerçant et contrôlant propriétaire, vendeur, magasin, permissions et abonnement actif.
- `cloudflare-request-auth.mjs`: compose la vérification du jeton Firebase et l'autorisation organisation/magasin/permission avant toute opération métier.
- `tests/cloudflare-request-auth.test.mjs`: tests de la chaîne complète d'autorisation de requête avec lecteur Firestore simulé.
- `tests/cloudflare-authorization.test.mjs`: tests isolés des contrôles commerçant, patron, vendeur, magasin, permissions et expiration d'abonnement.
- `tests/cloudflare-firebase.test.mjs`: tests unitaires avec une clé RSA de test générée localement, y compris les refus de chemins et de masques PATCH invalides ainsi qu'un PATCH signé de bout en bout avec réponses OAuth/Firestore simulées.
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
- Le transport documentaire est limité à des chemins de document et les PATCH exigent un masque explicite. Une couche transactionnelle distincte sait maintenant ouvrir une transaction Firestore, lire un document dans cette transaction et envoyer un commit atomique borné (create avec précondition d'absence, update avec masque, delete).
- **Ce transport ne remplace pas l'autorisation métier.** Le code appelant doit vérifier l'UID, le propriétaire, le rôle vendeur, l'affectation magasin, l'abonnement et l'idempotence avant chaque opération. Le compte de service contourne les Firestore Security Rules.
- Les tests transactionnels et les tests d'autorisation utilisent des réponses OAuth/Firestore simulées : aucun appel Firestore réel ni aucune donnée réelle. Le module de composition d'autorisation est prêt et testé, mais il n'est pas encore raccordé à des routes métier du Worker. Les primitives transactionnelles ne couvrent pas encore les requêtes composites/avancées, toutes les transformations serveur, les batches hors transaction ni une politique de nouvelle tentative complète.
- Dernière CI vérifiée sur le commit `e08e9d66a483d5ce20f354b3859b4fafaf186041` : 43 tests Cloudflare/Firebase, 62 tests Firestore, 32 tests patron-vendeur réussis, 0 échec ; contrôle PWA réussi. Ces tests sont automatisés/émulés et ne prouvent pas encore le fonctionnement sur un projet Firebase réel. Le dernier audit npm consulté signale 24 vulnérabilités (1 faible, 16 modérées, 7 élevées). Cet audit est actuellement informatif et ne bloque pas la CI ; ces vulnérabilités restent donc un point ouvert, même lorsque les tests passent.

## Prochaines étapes
1. Raccorder le contrôle d'autorisation à une route métier de test séparée, sans exposer de route de diagnostic en production.
2. Étendre les requêtes Firestore aux besoins réels de chaque fonction (filtres composites/pagination si nécessaires), compléter les transforms serveur et la gestion sûre des conflits/ABORTED, puis suivre l'inventaire et l'ordre du fichier `CLOUDFLARE_FUNCTION_MIGRATION_PLAN.md`.
3. Définir les autorisations IAM minimales du compte de service de test.
4. Valider chaque fonction dans les émulateurs et sur un environnement Firebase de test isolé. Ne basculer l'application qu'après validation.
