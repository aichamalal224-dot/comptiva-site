# COMPTIVA — Audit de séparation des données vendeur / patron

Date : 28 novembre 2026  
Branche : `comptiva/monthly-stability-audit`

## 1. Résultat de l'inspection du code actuel

L'inspection de `index.html` confirme que la fiche produit créée par l'application contient actuellement les champs suivants :

- `id`, `name`, `category`, `sku`, `quantity`, `purchasePrice`, `salePrice`, `alertAt`.

Le champ `purchasePrice` est le coût d'achat unitaire. Il ne doit pas être exposé au compte vendeur si le patron veut garder ses coûts, marges et bénéfices confidentiels.

La vente actuellement enregistrée contient notamment `product`, `quantity`, `unitPrice`, `total`, `date`, `saleType`, `clientId`, `method`, `paidAmount`, `creditAmount`, `cashPart`, `mobilePart` et éventuellement `stockProductId`. Le schéma actuel n'enregistre pas de coût d'achat ou de bénéfice dans cette vente. Il ne faut donc pas calculer ou afficher un bénéfice vendeur à partir d'une simple différence supposée.

Les achats et dépenses sont des tableaux distincts dans la base locale actuelle. Dans le prototype multi-magasins, leurs actions de lecture et d'écriture restent réservées au patron.

## 2. Risque critique confirmé

Firestore autorise ou refuse la lecture d'un document ; ses règles ne retirent pas certains champs d'un document que le vendeur a le droit de lire. Par conséquent, si un vendeur peut lire directement une fiche produit contenant `purchasePrice`, il peut aussi récupérer ce coût en interrogeant Firestore ou en inspectant les données réseau, même si l'interface masque ce champ.

Une simple condition JavaScript ou un champ masqué dans l'écran n'est pas une protection.

## 3. Correction apportée au prototype isolé

Le fichier `multi-store-model.js` expose maintenant deux contrôles complémentaires :

- `projectSellerProduct(product)` construit une projection positive par liste blanche : seuls l'identifiant, le nom, la catégorie, la référence, la quantité, le prix de vente et le seuil d'alerte peuvent être retournés.
- `validateSellerOperationalProduct(product)` refuse qu'un document destiné à être directement lisible par un vendeur contienne des champs sensibles de coût, d'achat, de marge, de bénéfice ou de valorisation. Le contrôle inspecte également les objets et tableaux imbriqués et reconnaît plusieurs variantes de noms de champs.

Les tests couvrent les fuites directes et imbriquées, y compris les variantes `purchasePrice`, `unit_cost`, `grossProfit`, `profit_margin`, `purchase_cost` et l'objet `financials`.

Ces fonctions sont des contrôles de modèle et de validation de schéma. Elles ne filtrent pas les documents déjà présents dans Firestore et ne remplacent pas les règles d'accès serveur.

## 4. Schéma de stockage à imposer avant ouverture des comptes vendeurs

Séparer physiquement les données opérationnelles et les données financières confidentielles :

- Document produit opérationnel, lisible par les vendeurs affectés : `id`, `organizationId`, `storeId`, `name`, `category`, `sku`, `quantity`, `salePrice`, `alertAt`, provenance et dates.
- Document financier produit, accessible uniquement au patron : `purchasePrice`, historique des coûts, coût moyen, valorisation du stock, marges et bénéfices calculés.
- Achats, dépenses, rapports financiers et journal des coûts : lecture réservée au patron.
- Ventes, dettes et remboursements : accès limité aux magasins affectés et aux actions du rôle ; aucune donnée de coût ou de bénéfice ne doit être copiée dans une projection vendeur.
- Les mouvements de stock doivent être conservés séparément des documents financiers, avec organisation, magasin, produit, quantité, auteur, date serveur et clé d'idempotence.

Les chemins exacts Firestore restent à valider avec les règles et les requêtes. Le principe non négociable est que le document vendeur ne contienne jamais les champs confidentiels.

## 5. Contrôles de droits du prototype

Le rôle vendeur est limité aux opérations quotidiennes du magasin affecté. Le rôle patron conserve les achats, dépenses, rapports, tableau de bord financier, gestion des magasins et des membres, ajustements de stock, annulations et audit.

Les permissions vendeurs personnalisées peuvent réduire les actions quotidiennes autorisées, jamais ajouter une action patron.

## 6. État de réalisation et limites

- [x] Inspection des champs produit et vente actuellement écrits par `index.html`.
- [x] Confirmation du risque lié à `purchasePrice` dans une fiche produit lisible.
- [x] Projection vendeur par liste blanche dans le prototype.
- [x] Validation récursive contre les champs sensibles dans le prototype.
- [x] Tests négatifs pour champs directs, imbriqués et variantes de noms.
- [ ] Séparation effective des documents opérationnels et financiers dans Firestore.
- [ ] Règles Firestore complètes limitant les lectures financières au patron.
- [ ] Adaptation des écrans et services de l'application à ces projections.
- [ ] Migration contrôlée des fiches produits existantes sans perte de coûts.
- [ ] Tests Firebase Emulator et tests de lecture réelle avec comptes patron/vendeur.

**Conclusion :** le prototype de validation est renforcé, mais le risque réel ne sera éliminé qu'après séparation des documents et application de règles Firestore testées. Ne pas activer les vendeurs sur les fiches produits actuelles contenant `purchasePrice` tant que cette séparation n'est pas faite.


## 7. Extension des projections vendeur — 28 novembre 2026

Le prototype fournit désormais des projections positives par liste blanche pour les ventes (projectSellerSale), les dettes (projectSellerDebt) et les remboursements (projectSellerPayment). Elles conservent les montants opérationnels nécessaires à l'encaissement et au suivi des crédits, mais omettent les champs de coûts, marges, bénéfices et notes internes non explicitement autorisés.

validateSellerOperationalRecord inspecte récursivement les objets et tableaux et refuse les champs financiers sensibles, y compris lorsqu'ils sont imbriqués. Cette validation ne doit jamais être considérée comme un filtre Firestore : les requêtes vendeurs doivent lire des documents opérationnels distincts, qui ne contiennent déjà aucun champ confidentiel.

Tests ajoutés : projection positive de vente, dette et remboursement ; exclusion de coûts, marges et bénéfices ; refus de champs sensibles imbriqués ; acceptation des champs de règlement opérationnels. Le harnais consolidé compte **185 assertions réussies** (173 appels d'assertion antérieurs + 12 nouveaux). Exécution isolée JavaScript, sans Firebase Emulator ni comptes réels.


## 8. Nouvelle vérification de l'application principale — 29 novembre 2026

Inspection fraîche de `index.html` sur la branche de travail (HEAD observé : `95b271d39dbe036698ad64f8d1afb5f4179eb3ab`) :

- `renderStock()` affiche explicitement `purchasePrice` et la différence `salePrice - purchasePrice` dans le tableau de stock. C'est cohérent pour l'écran actuel du commerçant propriétaire, mais ce rendu ne peut pas être réutilisé tel quel pour un compte vendeur.
- Le formulaire de création produit enregistre `purchasePrice` dans le même objet produit que les données opérationnelles.
- Aucun identifiant ou contrôle de rôle vendeur/magasin n'a été trouvé dans l'application principale : les recherches de `sellerUid`, `storeIds` et `ownerUid` retournent zéro occurrence dans `index.html`. Les occurrences de `role` trouvées sont des attributs HTML d'accessibilité, pas une autorisation métier.
- L'arborescence du dépôt ne contient toujours pas de fichier `firestore.rules`, de `firebase.json` ni de configuration Emulator. Les règles actives de production ne peuvent donc pas être confirmées à partir du dépôt.

### Décision de sécurité

Ne pas activer ni inviter de vendeurs sur la base de l'interface actuelle. Masquer simplement les colonnes d'achat ne serait pas une protection : le document produit et les données locales/cloud actuelles contiennent toujours le coût. Avant l'accès vendeur, il faut introduire une séparation de documents opérationnels/financiers, des autorisations serveur et des écrans filtrés par magasin, puis migrer les données sans perte.

### État de cette passe

- [x] Confirmer le rendu actuel du coût d'achat et de l'écart indicatif.
- [x] Confirmer l'absence de contrôles vendeur/magasin dans l'application principale.
- [x] Confirmer l'absence de configuration de règles/Emulator dans le dépôt.
- [ ] Séparation effective des documents Firestore et intégration des rôles : non réalisée.
- [ ] Tests Emulator et comptes réels patron/vendeur : non réalisés.

Aucune modification de l'application ni des règles Firebase n'a été faite pendant cette passe. Cette mise à jour documente le risque confirmé ; elle ne prétend pas le corriger.


## 9. Audit du flux réel de synchronisation des données — 29 novembre 2026

Inspection directe du flux Firebase et du stockage local dans `index.html` (HEAD de branche vérifié : `4b3e3275a90b4b0fa3486f10ec28a8c6cd80389b`) :

- Le compte commerçant utilise un document unique : `users/{uid}/comptivaData/main`.
- Le champ `db` de ce document contient l'ensemble des tables métier sérialisées, dont `products`, `sales`, `debts`, `payments`, `purchases` et `expenses`.
- `krediQueueCloudSave()` sérialise tout l'objet `db`, puis effectue un `.set({db: ...})` sur ce document. Ce n'est pas une transaction Firestore qui fusionne les opérations métier concurrentes.
- L'écoute `onSnapshot` fusionne les lignes locales et distantes par identifiant, mais cette fusion est une stratégie de synchronisation client ; elle ne protège pas deux appareils qui écrivent simultanément des versions complètes du document.
- Le marqueur local `comptiva_pending_{uid}` protège certaines fusions au retour en ligne sur un appareil. Il ne constitue pas un verrou distribué entre plusieurs appareils et ne résout pas les écritures concurrentes.
- Le coût d'achat `purchasePrice` demeure dans chaque objet produit et donc dans le même document cloud que les données opérationnelles.
- Le modèle multi-magasins prototype n'est pas branché à ce chemin de sauvegarde : aucune séparation par magasin, vendeur ou sous-document opérationnel/financier n'est réalisée ici.

### Risques confirmés

1. **Concurrence multi-appareils :** deux sessions peuvent charger le même état, modifier des lignes différentes puis remplacer successivement le document complet. Une écriture tardive peut ainsi effacer des changements de l'autre session.
2. **Accès vendeur :** donner accès au document actuel donnerait potentiellement accès à toutes les tables et aux coûts d'achat. Une simple dissimulation dans l'interface ne serait pas une autorisation.
3. **Partage patron/vendeurs :** ce schéma de snapshot global n'est pas adapté à plusieurs vendeurs actifs dans plusieurs magasins sans refonte de la persistance.

### Décision technique

Ne pas activer les vendeurs sur le document global actuel. La prochaine correction applicative doit être conçue comme une migration versionnée : données opérationnelles par organisation/magasin, données financières réservées au patron, écritures métier atomiques/idempotentes et règles Firestore testées. Ne pas convertir automatiquement les documents existants ni changer le chemin de sauvegarde avant d'avoir les règles actives, le schéma de production et un plan de migration avec sauvegarde et retour arrière.

### Vérifications exécutées

- [x] Relecture du flux local, du document Firestore, de `onSnapshot` et de la file d'écriture.
- [x] Relecture du modèle multi-magasins et relance de sa suite logique : **555 assertions réussies**.
- [ ] Tests de concurrence sur Firestore Emulator : non exécutés, configuration absente du dépôt.
- [ ] Vérification des règles Firestore réellement déployées : impossible depuis ce dépôt.
- [ ] Migration et intégration patron/vendeur dans l'application principale : non réalisées.

Cette section documente une limite réelle de synchronisation ; elle ne prétend pas la corriger.

## 10. Contrôle de présence vendeur — preuve d'une déconnexion explicite (30 novembre 2026)

Le modèle de présence pouvait auparavant afficher « Déconnecté » dès qu'un enregistrement portait sessionState: signed_out, sans exiger d'horodatage de déconnexion. Un simple état déclaré, sans date vérifiable, ne suffit pas à distinguer une déconnexion explicite d'une donnée incomplète ou périmée.

Correction du prototype :
- l'état signed_out n'est présenté comme « Déconnecté » que si signedOutAt est un horodatage ISO valide, non futur et égal ou postérieur au dernier heartbeat valide ;
- en l'absence de date, si elle est future ou antérieure au dernier heartbeat, le patron voit « Connexion non confirmée » ;
- un heartbeat actif et récent reste nécessaire pour afficher « Connecté ».

Trois tests de non-régression couvrent l'absence de date, une date future et une date antérieure au heartbeat. La suite du modèle JavaScript a été relancée : **659 assertions réussies**.

**Limite importante :** signedOutAt doit être écrit avec une horloge serveur de confiance et protégé par les règles Firebase. Cette correction du modèle ne prouve ni l'origine serveur de l'horodatage, ni l'existence d'une interface de présence, ni l'activation des règles en production.


## 11. Présence vendeur — preuve de déconnexion renforcée (30 novembre 2026)

Une revue complémentaire a trouvé qu'un état `signed_out` accompagné d'une date de déconnexion pouvait encore être accepté lorsque l'horodatage du heartbeat était absent ou invalide. Le modèle exige maintenant les deux horodatages serveur valides : heartbeat antérieur ou égal à l'heure courante, puis `signedOutAt` postérieur ou égal au heartbeat et non futur. Sans heartbeat vérifiable, l'écran patron doit afficher « Connexion non confirmée », pas « Déconnecté ».

Un test supplémentaire couvre explicitement le cas d'une date de déconnexion présente mais sans heartbeat valide. La suite isolée passe désormais à **660 assertions**. Cette correction reste une validation de modèle : le heartbeat et la déconnexion devront être écrits par un mécanisme serveur fiable et protégés par les règles Firebase. Elle ne constitue pas un test Firebase ni une intégration de l'écran.


## 12. Historique des remboursements après suspension d'un vendeur (30 novembre 2026)

Un défaut de continuité a été identifié dans la validation des remboursements de dette : l'historique exigeait que l'auteur d'un ancien paiement soit encore membre actif. Après suspension légitime d'un vendeur, le patron pouvait donc être empêché de poursuivre le recouvrement d'une dette contenant un remboursement valide effectué auparavant par ce vendeur.

Le contrôle distingue maintenant l'auteur historique du nouvel acteur : un paiement antérieur peut rester valide si son auteur était le patron actif ou un vendeur affecté au magasin avec la permission `payments:create`, même si ce vendeur est désormais suspendu. La nouvelle opération reste soumise à l'autorisation courante de son propre auteur. Un test couvre le cas du patron qui poursuit le recouvrement après suspension du vendeur.

La suite isolée passe à **661 assertions**. La validation serveur doit toujours relire l'historique et l'état d'adhésion dans une transaction Firestore ; ce changement ne remplace pas cette transaction et n'est pas encore un test d'intégration Firebase.


## Correction — chronologie stricte des retours clients (30 novembre 2026)

Le contrôle d'un retour client vérifiait le format ISO de sa date, mais ne comparait pas systématiquement cette date à l'heure de référence ni à la date de la vente d'origine. Un retour correctement formaté pouvait donc être horodaté dans le futur ou avant la vente.

`validateSaleReturn` exige maintenant que la date du retour soit valide, postérieure ou égale à la création de la vente et antérieure ou égale à l'heure de référence fournie. Deux tests négatifs couvrent explicitement le retour futur et le retour antérieur à la vente.

Cette correction valide le contrat du modèle JavaScript uniquement. Le backend doit continuer à attribuer les dates avec une horloge serveur fiable et à vérifier vente, retour, remboursements et mouvement de stock dans une transaction atomique. Aucun test Firebase ni déploiement n'est revendiqué.
