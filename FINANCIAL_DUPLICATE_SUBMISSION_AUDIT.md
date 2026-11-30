# COMPTIVA — audit des doubles soumissions financières

Date : 30 novembre 2026  
Branche : `comptiva/monthly-stability-audit`

## Périmètre vérifié

Lecture du chemin réel `saveForm(e)`, de `saveDB()`, de `id(prefix)` et de `krediQueueCloudSave()` dans `index.html`. Aucun changement n'a été apporté aux données de production et aucun déploiement n'a été effectué.

## Résultats confirmés

1. **Double clic sur le même formulaire : protection présente.** Dès l'entrée dans `saveForm`, `form.dataset.comptivaSaving` passe à `1`. Une nouvelle soumission du même formulaire retourne immédiatement. Le bouton de soumission est désactivé pendant le traitement.
2. **Fin du traitement : réouverture du formulaire.** Le bloc `finally` remet le verrou à `0` et réactive le bouton, y compris après un retour anticipé.
3. **Échec du stockage local : rollback.** `saveDB()` retourne `false` si la protection de récupération bloque l'écriture ou si `localStorage.setItem` échoue. `saveForm` restaure alors la copie précédente de la base locale et n'affiche pas de confirmation de réussite.
4. **Confirmation cloud distincte.** `saveDB()` déclenche la file cloud, mais retourne après l'enregistrement local. Le message utilisateur précise que l'état de synchronisation doit être vérifié. Le verrou du formulaire n'est donc pas une preuve d'écriture Firebase.
5. **Limite de portée.** Le verrou appartient à l'élément formulaire dans un onglet. Il ne coordonne ni deux onglets, ni deux appareils, ni deux sessions. Les identifiants générés côté navigateur et le `.set()` du document complet ne constituent pas une clé d'idempotence serveur.

## Scénarios de contrôle statique

| Scénario | Résultat du code |
|---|---|
| Deux événements submit successifs sur le même formulaire pendant le traitement | Le second est ignoré |
| Écriture localStorage refusée | Données précédentes restaurées par saveForm |
| Firebase indisponible après sauvegarde locale | Données locales conservées, synchronisation en attente |
| Deux appareils valident simultanément un paiement | Non protégé par le verrou actuel |
| Réémission réseau d'une opération financière | Aucune clé d'idempotence serveur constatée |

## Correction requise avant validation financière

Ne pas ajouter une pseudo-protection locale qui ferait croire à une garantie multi-appareils. La correction robuste doit être faite côté serveur : identifiant d'opération idempotent créé avant soumission, transaction Firestore qui relit le solde et vérifie l'identifiant avant écriture, puis enregistrement atomique du paiement et du nouveau solde/version. Les ventes et mouvements de stock doivent suivre le même principe atomique. Ajouter des tests Firebase Emulator pour les soumissions concurrentes et les répétitions de requêtes.

## Statut

- Protection double-clic dans un formulaire : **présente, vérifiée dans le code**.
- Rollback en cas d'échec local : **présent, vérifié dans le code**.
- Idempotence inter-onglets / inter-appareils : **absente / non validée**.
- Transaction financière côté serveur : **absente du chemin audité / non validée**.
- Tests Firebase Emulator et essais réels : **non effectués**.

Ce rapport est un constat de code, pas une certification de sécurité ni une validation de production.
