# Audit — sécurisation serveur de l’essai COMPTIVA

Date : 30 novembre 2026  
Branche : `comptiva/monthly-stability-audit`

## Objet
Vérifier si le Cloudflare Worker existant peut calculer et créer la période d’essai de 14 jours à partir d’une heure serveur, sans ouvrir les routes administrateur ni contourner les règles Firebase.

## Éléments vérifiés
- `cloudflare-worker.js` est le Worker `comptiva-public-api`.
- Les routes présentes concernent la santé du service, les demandes COMPTIVA PUB, l’administration de ces demandes et les rendus vidéo.
- Le Worker contient une vérification cryptographique de jeton Firebase ID : signature RS256 via les clés publiques Firebase, audience, émetteur, UID Créateur, expiration et contrôle de l’heure d’émission.
- Cette fonction s’appelle `verifyCreator` et impose explicitement `claims.sub === CREATOR_UID`. Elle ne peut donc pas servir telle quelle à authentifier un commerçant.
- `wrangler.toml` déclare un binding D1 nommé `DB` pour la base publicités COMPTIVA. Aucun binding Firestore ni configuration de service Firebase Admin n'apparaît dans ce fichier.
- Aucune route d’essai ou d’abonnement commerçant n’apparaît dans le Worker inspecté.

## Conclusion technique
Le Worker possède une brique réutilisable pour vérifier un jeton Firebase, mais il n’est pas actuellement un service d’abonnement. Ajouter une route qui ferait confiance à un UID fourni dans le JSON serait dangereux. Réutiliser directement `verifyCreator` serait également incorrect, car cela refuserait les commerçants et ne validerait pas leurs droits.

Pour créer un essai fiable, il faut une fonction serveur dédiée qui :
1. vérifie la signature et les claims du jeton Firebase du commerçant (sans exiger l’UID Créateur) ;
2. prend l’UID uniquement depuis le jeton vérifié, jamais depuis le corps de la requête ;
3. utilise une heure serveur ;
4. lit et crée le document `merchantSubscriptions/{uid}` de façon atomique ;
5. refuse toute recréation ou prolongation si un document existe déjà, sauf procédure administrative autorisée ;
6. garde les secrets de service côté serveur et n’accorde aucun accès général aux autres abonnements ;
7. renvoie le document relu depuis le serveur.

Deux voies sûres à évaluer avant codage : une Cloud Function Firebase dédiée, ou une route Worker avec authentification Firebase générale et accès Firestore REST correctement signé côté serveur. La seconde exige une identité serveur/service account et une gestion de ses secrets, qui ne sont pas établies par les fichiers Worker/Wrangler inspectés.

## Décision de sécurité
**Aucune route d’essai n’a été ajoutée.** Il serait prématuré de modifier le Worker sans confirmer le mécanisme serveur d’accès Firestore et les règles actives. Les routes Creator COMPTIVA PUB ne doivent pas être élargies à cette occasion.

## État de cette étape
- Inspection du Worker et de sa configuration : effectuée.
- Présence d’une vérification Firebase cryptographique : confirmée, mais limitée au Créateur.
- Calcul serveur de l’essai : absent.
- Accès serveur Firestore pour gérer les abonnements : non établi.
- Tests Firebase/émulateur et tests d’horloge : non effectués.
- Modification fonctionnelle, déploiement ou publication : aucun.

## Prochaine vérification nécessaire
Confirmer la disponibilité et la méthode de gestion des identifiants serveur Firebase, puis examiner les règles Firestore réellement actives. Sans ces deux éléments, ne pas déployer de correction d’essai.
