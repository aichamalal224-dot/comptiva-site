# COMPTIVA — Audit séparation des sessions et demandes de paiement

Date : 2026-11-30
Branche : `comptiva/monthly-stability-audit`

## Constat 1 — Cloisonnement local par compte
La fonction `krediUseAccountStore(uid)` construit les clés :
- `comptiva_user_v1_{uid}` pour les données du commerce ;
- `comptiva_subscription_v1_{uid}` pour les paramètres et demandes de paiement du compte.

Le listener Auth sélectionne ces clés à chaque connexion. À la déconnexion, il revient aux clés invitées et remplace les données affichées par une base vide. Les callbacks Firestore vérifient également l'UID actif avant d'appliquer les snapshots. Ces contrôles constituent de bonnes protections côté navigateur.

Limite : ce cloisonnement local ne remplace pas les règles Firestore. L'isolation distante doit être vérifiée dans les règles réellement déployées, qui ne sont pas disponibles dans ce dépôt.

## Constat 2 — Rupture du parcours des demandes de paiement
Le formulaire commerçant ajoute les demandes dans `subscription.requests`, puis `saveSubscription()` les écrit dans le `localStorage` de la session courante. La clé étant suffixée par l'UID du commerçant, chaque demande reste sur son appareil/stockage local.

L'écran Créateur construit sa liste à partir de son propre `subscription.requests`. Il ne lit aucune collection Firestore centralisée de demandes marchands. Par conséquent, une demande déposée par un commerçant ne peut pas apparaître dans la liste du Créateur sur son compte.

La vérification `verifyPayment()` est elle aussi locale. L'approbation est volontairement refusée dans cette démonstration ; le refus local ne synchronise pas une décision serveur.

## Constat 3 — Déconnexion et changement de compte
Contrôles présents :
- arrêt de l'écoute Firestore précédente ;
- compteur de génération Auth pour ignorer les opérations asynchrones obsolètes ;
- sauvegarde locale avant déconnexion ;
- marqueur `comptiva_pending_{uid}` quand une synchronisation reste en attente ;
- blocage de la déconnexion si le marqueur de protection ne peut pas être écrit ;
- sélection de l'espace local à partir de l'UID après connexion.

Limites non testées :
- deux comptes réels successifs dans un même navigateur ;
- changement de compte pendant une écriture Firestore ;
- fermeture forcée du navigateur pendant une synchronisation ;
- panne de stockage local et récupération réelle ;
- règles Firestore actives et accès croisé entre UID.

## Décision de correction
Aucun code d'interface n'a été modifié dans cette étape. Une correction locale du tableau Créateur ne résoudrait pas la cause : les demandes ne quittent jamais le stockage du commerçant. La bonne correction nécessite une collection Firestore dédiée (par exemple `merchantPaymentRequests/{requestId}`), des règles qui autorisent uniquement le commerçant propriétaire à créer/lire sa demande et le Créateur à la consulter/traiter, puis une transition d'état atomique et auditée.

Le document serveur d'abonnement doit rester la source de vérité. Le navigateur ne doit jamais pouvoir s'auto-attribuer un statut payé.

## Priorités techniques
1. Créer le flux Firestore centralisé des demandes de paiement.
2. Enregistrer UID, référence normalisée, montant 75 000 GNF, moyen, date serveur et statut.
3. Protéger la lecture et les transitions de statut par règles strictes ou backend.
4. Empêcher les références en double côté serveur.
5. Tester deux comptes distincts et les changements de session dans Firebase Emulator.
6. Revalider les règles Firestore déployées avant toute mise en service.

## Conclusion
Le cloisonnement des clés locales et plusieurs garde-fous du listener Auth sont présents dans le code. En revanche, la communication des demandes de paiement entre commerçant et Créateur est **absente**. L'isolation Firebase réelle et le cycle multi-comptes restent **non validés**.
