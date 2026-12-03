# COMPTIVA — Audit abonnement et vérification des paiements

Date de l'audit : 2026-11-30
Branche : `comptiva/monthly-stability-audit`

## Périmètre inspecté
Analyse statique de `index.html` : `loadSubscription`, `saveSubscription`, `krediApplyCloudTrial`, `krediLoadMerchantSubscription`, `startTrial`, soumission des demandes de paiement, `verifyPayment` et `renderSubscription`.

## Résultats confirmés

### 1. Essai gratuit
- La création d'une fiche `merchantSubscriptions/{uid}` passe par une transaction Firestore et refuse de recréer une fiche existante : protection contre deux démarrages concurrents.
- La création exige une connexion réseau et une boutique Firebase ; aucun essai local n'est créé si ces conditions manquent.
- La date de début utilise `serverTimestamp()`, mais `trialEnd` est calculée avec l'horloge du téléphone (`new Date()`). Une horloge client fausse peut donc décaler la durée réelle. L'atomicité de création ne corrige pas ce défaut.
- Le lecteur `krediApplyCloudTrial` n'accepte que `status === 'trial'`. Il valide l'UID, les dates et une durée maximale de 14 jours.

### 2. Abonnements payants
- `krediLoadMerchantSubscription` lit bien le document Firebase, mais délègue à `krediApplyCloudTrial`.
- **Correction de l'audit précédent :** le code actuel de `krediApplyCloudTrial` traite bien les statuts `active` et `paid`. Il exige un `uid` correspondant et une échéance `paidUntil` convertible en date, puis enregistre `cloudStatus` et `cloudPaidUntil` dans le stockage local. Les statuts `expired` et `suspended` sont également pris en charge.
- `krediLoadMerchantSubscription` lit le document correspondant à l'UID depuis la source serveur (`get({source:'server'})`) et applique cette fonction après avoir revérifié que la session et la boutique n'ont pas changé.
- La suite contient déjà des tests statiques qui acceptent un statut `paid` avec une échéance valide et rejettent une échéance absente/invalide ou un UID différent. Cela valide le traitement client du document, pas l'existence d'un vrai paiement.
- `paidUntil` local sans `cloudStatus` reste explicitement traité comme « ancienne validation locale — non reconnue ». Ce champ local seul ne constitue pas une activation fiable.
- La comparaison d'affichage de `paidUntil` utilise l'horloge du navigateur (`Date.now()`), mais les règles Firestore contrôlent les écritures avec `request.time` contre l'échéance serveur. L'affichage peut donc être décalé si l'horloge du téléphone est fausse ; l'autorisation d'écrire reste contrôlée côté règles.
- Aucun verrouillage central de toutes les opérations de l'application par état d'abonnement n'a été démontré dans ce périmètre.

### 3. Demandes et vérification des paiements
- Une demande de paiement (75 000 GNF) est ajoutée dans `localStorage` uniquement. Le message affiché le dit explicitement.
- La détection des références en double ne porte que sur les demandes présentes sur cet appareil.
- Les coordonnées Orange Money et le nom du bénéficiaire sont également enregistrés localement, pas dans une source serveur partagée.
- `verifyPayment(id, true)` refuse volontairement toute approbation depuis cette démonstration et indique qu'une confirmation serveur du prestataire est nécessaire.
- Le refus est lui aussi local à l'appareil ; il ne constitue pas une décision serveur synchronisée.
- Aucun webhook ou vérificateur serveur de paiement n'a été identifié dans les fichiers inspectés. Le Worker présent dans le dépôt est consacré à COMPTIVA PUB, pas à l'activation d'abonnements marchands.

## Décision de correction
Le précédent constat disant que les statuts `active/paid` n'étaient pas lus était inexact au regard du code présent sur cette branche ; il est corrigé ici. Le traitement client de ces statuts existe déjà et les règles réservent leur modification au Créateur. Il reste néanmoins impossible de conclure à un paiement réel : aucune API/webhook de prestataire ni procédure de rapprochement serveur n'a été identifiée. Il serait dangereux d'ajouter une activation depuis le navigateur ou de transformer une demande locale en paiement confirmé.

## Corrections nécessaires avant lancement
1. Définir un schéma serveur unique pour les statuts `trial`, `active`, `expired`, `suspended`, avec `paidUntil` et dates de référence serveur.
2. Calculer et imposer l'échéance d'essai côté serveur, pas à partir de l'horloge du téléphone.
3. Enregistrer les demandes de paiement dans Firestore avec UID, montant, devise, moyen, référence normalisée, date serveur et statut.
4. Mettre en place une vérification serveur réelle (API/webhook du prestataire ou rapprochement manuel authentifié par le Créateur) avant tout passage à `active`.
5. Appliquer le contrôle d'accès à chaque opération d'écriture via règles Firestore et/ou backend ; l'affichage du statut dans l'interface ne suffit pas.
6. Compléter les tests d'expiration, suspension, changement de compte et perte de réseau pour les statuts payants déjà lus depuis Firebase ; distinguer l'état affiché localement de l'autorisation serveur.
7. Configurer les coordonnées de paiement depuis une source serveur protégée, pas depuis le stockage local du navigateur.

## Tests réalisés et limites
- Relecture du code source réel sur la branche indiquée et extraction des fonctions ciblées.
- Vérification statique des chemins de création, lecture, affichage et validation des paiements.
- Vérification des tests existants sur l'acceptation d'un statut `paid` avec UID correspondant et échéance valide, et sur le rejet des données payantes incohérentes.
- Aucun test de paiement réel, webhook, émulateur Firestore, règles actives ou parcours multi-appareils n'a été exécuté.
- Conclusion : abonnement payant et vérification des paiements **non validés pour la mise en production**.


## Correction — échéance de l'essai calculée côté serveur (2 décembre 2026)

Le calcul de la date de fin d'essai ne dépend plus de l'horloge du téléphone.

- Une callable Firebase `startMerchantTrial` authentifie le commerçant et prend exclusivement l'UID du jeton Firebase.
- La fonction vérifie l'existence de sa fiche dans `merchantDirectory`, puis crée atomiquement `merchantSubscriptions/{uid}`.
- `trialStart` et `trialEnd` sont calculés côté serveur pour une durée exacte de 14 jours.
- Si une fiche d'abonnement existe déjà (essai, abonnement payé, expiré ou suspendu), elle n'est jamais recréée ni prolongée.
- Le navigateur ne crée plus directement le document d'abonnement. Les règles Firestore refusent désormais toute création client ; la création passe par la fonction de confiance.
- L'interface relit la fiche depuis Firestore après l'appel et conserve les protections contre les réponses tardives lors d'un changement de compte.

### Tests ajoutés
- Firebase Emulator : création directe d'un essai par le client refusée par les règles.
- Intégration Functions/Firestore Emulator : identité issue de la session malgré un UID falsifié dans le corps, dates serveur espacées de 14 jours, absence de prolongation au second appel et préservation d'un abonnement déjà payé.
- Les tests ne constituent pas une activation réelle d'abonnement payant ni une vérification d'un paiement Orange Money/MTN.

### État restant avant lancement
La création serveur de l'essai est corrigée sur la branche de travail. Le parcours de paiement reste non opérationnel : les demandes de paiement demeurent locales à l'appareil et aucune API/webhook de prestataire n'est connecté. Ne pas activer un abonnement payant sur la seule base d'une demande ou d'une référence saisie par le commerçant.
