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
- Les statuts payants `active` et `paid` ne sont pas traités par cette fonction. La vue actuelle ne charge donc pas un abonnement payé confirmé depuis Firebase.
- `paidUntil` existe dans le modèle local, mais `renderSubscription` l'étiquette explicitement comme « ancienne validation locale — non reconnue ». Ce champ local ne constitue pas une activation fiable.
- Aucun verrouillage central de toutes les opérations de l'application par état d'abonnement n'a été démontré dans ce périmètre.

### 3. Demandes et vérification des paiements
- Une demande de paiement (75 000 GNF) est ajoutée dans `localStorage` uniquement. Le message affiché le dit explicitement.
- La détection des références en double ne porte que sur les demandes présentes sur cet appareil.
- Les coordonnées Orange Money et le nom du bénéficiaire sont également enregistrés localement, pas dans une source serveur partagée.
- `verifyPayment(id, true)` refuse volontairement toute approbation depuis cette démonstration et indique qu'une confirmation serveur du prestataire est nécessaire.
- Le refus est lui aussi local à l'appareil ; il ne constitue pas une décision serveur synchronisée.
- Aucun webhook ou vérificateur serveur de paiement n'a été identifié dans les fichiers inspectés. Le Worker présent dans le dépôt est consacré à COMPTIVA PUB, pas à l'activation d'abonnements marchands.

## Décision de correction
Aucun changement fonctionnel n'a été poussé dans cette étape. Il serait dangereux de simplement accepter `active/paid` côté navigateur : sans écriture serveur réservée au Créateur ou confirmation vérifiée du prestataire, un client pourrait fabriquer son statut ou son échéance. De même, transformer une demande locale en paiement confirmé serait trompeur.

## Corrections nécessaires avant lancement
1. Définir un schéma serveur unique pour les statuts `trial`, `active`, `expired`, `suspended`, avec `paidUntil` et dates de référence serveur.
2. Calculer et imposer l'échéance d'essai côté serveur, pas à partir de l'horloge du téléphone.
3. Enregistrer les demandes de paiement dans Firestore avec UID, montant, devise, moyen, référence normalisée, date serveur et statut.
4. Mettre en place une vérification serveur réelle (API/webhook du prestataire ou rapprochement manuel authentifié par le Créateur) avant tout passage à `active`.
5. Appliquer le contrôle d'accès à chaque opération d'écriture via règles Firestore et/ou backend ; l'affichage du statut dans l'interface ne suffit pas.
6. Charger et valider les abonnements payants depuis Firebase, avec tests d'expiration, suspension, changement de compte et perte de réseau.
7. Configurer les coordonnées de paiement depuis une source serveur protégée, pas depuis le stockage local du navigateur.

## Tests réalisés et limites
- Relecture du code source réel sur la branche indiquée et extraction des fonctions ciblées.
- Vérification statique des chemins de création, lecture, affichage et validation des paiements.
- Aucun test de paiement réel, webhook, émulateur Firestore, règles actives ou parcours multi-appareils n'a été exécuté.
- Conclusion : abonnement payant et vérification des paiements **non validés pour la mise en production**.
