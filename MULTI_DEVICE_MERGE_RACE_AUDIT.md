# COMPTIVA — Audit complémentaire de fusion multi-appareils

Date : 2026-11-30
Branche : `comptiva/monthly-stability-audit`

## Contrôles effectués

Fonctions examinées dans `index.html` :
- `krediRemoteDBIsStructurallyValid`
- `krediRemoteDBIsFinanciallyValid`
- `krediMergeDatabases`
- écoute Firestore `onSnapshot`
- `krediQueueCloudSave`

## Protections confirmées

1. Les snapshots distants sont contrôlés structurellement avant fusion.
2. Les identifiants présents dans chaque table distante doivent être uniques.
3. Les références financières distantes (vente/dette/client/produit/paiement) sont vérifiées avant fusion.
4. Le marqueur local `comptiva_pending_{uid}` donne priorité aux données locales en attente.
5. Le verrou `krediApplyingCloud` évite que la réception d'un snapshot déclenche elle-même une sauvegarde locale pendant l'application.
6. L'écoute Firestore vérifie l'UID actif avant d'appliquer les données.

## Défauts et risques confirmés

### A. Suppressions non représentées
La fusion ne possède aucun tombstone (marqueur durable de suppression). Si un appareil supprime une ligne alors qu'un autre appareil conserve une ancienne copie, la fusion par union peut réintroduire cette ligne supprimée. Ce comportement a déjà été reproduit dans l'audit multi-appareils précédent.

### B. Conflits de modification silencieux
Pour un même identifiant, `krediMergeDatabases` choisit l'objet d'une seule source selon `preferLocal`. Il n'existe ni version par ligne, ni comparaison de date de modification fiable, ni écran de résolution. Une modification plus récente sur l'autre appareil peut être remplacée.

### C. Validation locale incomplète avant fusion
Le validateur distant contrôle les doublons d'identifiants dans le snapshot Firebase. Le chargement local vérifie principalement la structure des tableaux ; la fonction de fusion construit une Map par identifiant et peut donc écraser silencieusement des lignes locales ayant un même identifiant. Le jeu local fusionné n'est pas revalidé avec les mêmes contrôles financiers avant son écriture locale ou son envoi cloud.

### D. Validation uniquement avant fusion
Les références financières du document distant sont vérifiées avant fusion, mais le résultat de la fusion n'est pas systématiquement soumis à `krediRemoteDBIsFinanciallyValid` avant son enregistrement et sa synchronisation. Une combinaison locale/distante peut donc créer un résultat incohérent même si chaque côté a passé son contrôle séparément.

### E. Écriture document complet
La synchronisation remplace le document `users/{uid}/comptivaData/main` par un document contenant toute la base. Il n'y a pas de transaction par ligne ni de version de document conditionnelle. Deux appareils peuvent donc écraser leurs changements concurrents.

## Tests statiques / scénarios

- Confirmation de l'absence de tombstone : PASS (défaut confirmé).
- Confirmation du choix d'une seule version d'une ligne conflictuelle : PASS (défaut confirmé).
- Confirmation que le contrôle des IDs distants existe : PASS.
- Confirmation que le résultat fusionné n'est pas revalidé dans le chemin examiné : PASS (défaut confirmé).
- Tests navigateur/Firebase Emulator : NON EXÉCUTÉS.

## Décision de correction

Aucun changement improvisé n'a été appliqué à la fusion. Ajouter un tombstone ou un contrôle de version dans le seul document actuel sans migration et sans règles Firestore testées pourrait provoquer la suppression ou la réapparition de données. La correction doit être conçue comme une migration versionnée :

1. Ajouter un identifiant stable de mutation et une version par ligne.
2. Enregistrer les suppressions comme tombstones avec date/version, puis les purger seulement après une politique de réplication sûre.
3. Revalider localement et financièrement le résultat fusionné avant toute écriture.
4. Remplacer l'écriture complète non conditionnelle par transactions/contrôle de version côté Firestore.
5. Tester deux sessions simultanées, modifications concurrentes, suppression sur un appareil, hors-ligne prolongé, reprise réseau, doublons et changement de compte dans Firebase Emulator.

## Conclusion
Le contrôle du snapshot distant est présent, mais la fusion multi-appareils reste **non sûre pour une mise en production** tant que les suppressions, conflits, validations après fusion et écritures concurrentes ne sont pas traités. Aucun merge ni déploiement n'a été effectué.
