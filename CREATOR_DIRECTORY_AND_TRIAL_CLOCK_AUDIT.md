# COMPTIVA — Audit du répertoire Créateur et de l'horloge de l'essai

Date : 30 novembre 2026  
Branche : `comptiva/monthly-stability-audit`

## 1. Répertoire commerçant — flux observé

L'application appelle `krediTrackMerchant(user)` à la connexion d'un compte commerçant. La fonction écrit avec `.set(..., {merge:true})` dans `merchantDirectory/{uid}` les champs `uid`, `email`, `displayName` et `updatedAt: serverTimestamp()`.

Le tableau Créateur lit toute la collection `merchantDirectory`, puis lit séparément `merchantSubscriptions/{merchantUid}` pour chaque commerçant. L'écran affiche le nom, l'e-mail, l'UID et la date issue de `updatedAt`.

### Risques et limites confirmés

- L'écriture du répertoire est déclenchée depuis le client. Elle ne constitue pas une preuve d'identité à elle seule : les règles doivent imposer que le document corresponde à `request.auth.uid`, que l'e-mail corresponde au jeton authentifié si ce champ est conservé, et que le compte commerçant ne puisse pas écrire les champs réservés au serveur.
- Le Créateur lit la collection complète. Cette lecture doit être explicitement limitée au compte Créateur par les règles Firestore ; le contrôle JavaScript `krediIsCreator()` ne protège pas la base.
- L'écran fait une lecture d'abonnement par commerçant après la lecture du répertoire (modèle N+1). Avec un grand nombre de commerçants, cela augmente le nombre de lectures et le temps de chargement. Une pagination et une stratégie de lecture groupée/serveur seront nécessaires à l'échelle.
- La date affichée sous « Dernière activité » est `updatedAt`, actualisée lors de l'inscription/connexion au répertoire. Elle représente la dernière mise à jour de la fiche, pas nécessairement une activité réelle dans l'application.
- Une fiche de répertoire peut être absente si l'écriture client échoue ; le code journalise alors un avertissement, sans mécanisme de reprise confirmé dans cette fonction.

## 2. Essai gratuit — défaut de confiance de l'horloge

Dans `startTrial()`, la date de début est créée avec `FieldValue.serverTimestamp()`, mais la date de fin est calculée comme suit : `new Date()` puis ajout de 14 jours, avant d'être écrite comme Timestamp Firestore.

La transaction empêche deux appareils de créer deux fiches d'essai simultanément, mais elle ne rend pas l'horloge du téléphone fiable. Le fait de relire ensuite le document depuis le serveur confirme l'écriture ; cela ne prouve pas que la date de fin a été calculée à partir de l'heure serveur.

### Scénarios de risque

1. Horloge du téléphone avancée : la date de fin peut être repoussée et prolonger l'essai.
2. Horloge du téléphone retardée : la date de fin peut être trop proche, voire déjà passée.
3. Deux appareils avec des horloges différentes : la transaction évite la création concurrente, mais le premier appareil qui gagne impose sa date de fin locale.

## 3. Correction sûre requise

Ne pas remplacer ce calcul par une autre lecture de `new Date()` ou par une simple validation d'interface.

La correction doit déplacer la création de l'essai vers une fonction serveur authentifiée :
- vérifier le jeton Firebase et l'UID ;
- refuser si une fiche d'abonnement existe déjà ;
- obtenir l'heure côté serveur ;
- écrire `trialStart` et `trialEnd = serverNow + 14 jours` dans une transaction ;
- empêcher toute prolongation ou réinitialisation par le client ;
- relire et afficher la fiche confirmée.

Le Worker actuellement inspecté sert les fonctions COMPTIVA PUB ; aucune route d'abonnement commerçant n'a été confirmée. Il ne faut donc pas ajouter une route de paiement/abonnement sans vérifier la configuration Firebase Admin, les secrets et la stratégie de déploiement.

## 4. Tests à exécuter avant validation

- Horloge téléphone +30 jours : essai toujours limité à 14 jours serveur.
- Horloge téléphone -30 jours : essai toujours limité à 14 jours serveur.
- Deux appareils démarrent l'essai en même temps : une seule fiche et une seule période.
- Essai existant/expiré : aucun redémarrage ni prolongation côté client.
- Compte non authentifié ou UID d'un autre compte : écriture refusée.
- Compte commerçant tente de lire le répertoire complet : refusé.
- Compte non Créateur tente de lire les abonnements d'un autre UID : refusé.
- Grand répertoire : pagination et coût de lecture mesurés.

## 5. État de cette passe

- [x] Inspection du flux d'inscription au répertoire.
- [x] Inspection des lectures du tableau Créateur.
- [x] Identification de la dépendance à l'horloge locale dans le calcul de l'essai.
- [x] Définition des corrections serveur et tests nécessaires.
- [ ] Règles Firestore actives récupérées et validées.
- [ ] Fonction serveur d'essai authentifiée implémentée.
- [ ] Tests Emulator et tests avec horloges simulées exécutés.
- [ ] Pagination du répertoire intégrée et mesurée.

Aucune modification de code métier, aucune règle Firebase et aucune configuration Worker n'ont été changées pendant cette passe. Aucun test Firebase ni déploiement n'est revendiqué.
