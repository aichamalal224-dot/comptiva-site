# Audit COMPTIVA — synchronisation multi-appareils

Date : 30 novembre 2026  
Branche : `comptiva/monthly-stability-audit`  
Périmètre : `index.html`, fonction `krediMergeDatabases` et écouteur Firestore `onSnapshot`.

## Constat vérifié

La synchronisation actuelle stocke le registre complet du commerce dans un seul document Firestore :

`users/{uid}/comptivaData/main`

La sauvegarde automatique envoie le contenu complet avec `.set({db, updatedAt})`. Le verrou `krediSaveInFlight` empêche deux envois simultanés dans une même instance JavaScript, mais il ne coordonne pas deux téléphones/ordinateurs distincts.

La fusion `krediMergeDatabases(localData, remoteData, preferLocal)` rapproche les lignes par identifiant. En cas de même identifiant modifié différemment sur deux appareils, elle choisit silencieusement la ligne locale ou distante selon `preferLocal`; elle ne compare ni version ni date de modification par ligne.

Les suppressions ne sont pas représentées par des tombstones. Comme la fusion est une union des lignes présentes, une ligne supprimée sur un appareil mais encore présente sur l'autre peut réapparaître.

## Tests ciblés sur la fonction actuelle

Tests exécutés sur la fonction extraite du fichier de la branche d'audit :

1. La priorité locale conserve la version locale d'une ligne en conflit — réussi.
2. La fusion conserve un nouvel enregistrement distant — réussi.
3. La priorité distante peut remplacer la version locale concurrente — réussi.
4. Sans tombstone, une ligne supprimée localement peut réapparaître depuis le distant — réussi.

Résultat : 4/4 scénarios reproduits. Ces tests démontrent le comportement actuel ; ils ne constituent pas un test Firebase multi-appareils réel.

## Correction requise avant validation

Ne pas remplacer ce comportement par une simple fusion plus agressive côté navigateur. Une correction fiable doit être atomique côté serveur :

- transactions Firestore ou écritures versionnées avec contrôle de révision ;
- conflits détectés et conservés pour arbitrage, sans écrasement silencieux ;
- suppressions enregistrées comme tombstones versionnés, puis purgées uniquement après convergence confirmée ;
- opérations financières idempotentes et append-only, séparées du document complet ;
- tests Firebase Emulator avec deux clients concurrents, déconnexion/reconnexion et suppression sur un appareil.

## Décision d'audit

**Point synchronisation multi-appareils : NON VALIDÉ.**  
Le verrou actuel ne protège que chaque navigateur individuellement. Les quatre scénarios ciblés confirment les risques de conflit et de résurrection des suppressions.

Aucune modification de `main`, aucun déploiement et aucune modification des règles Firebase actives n'ont été effectués. Ne pas annoncer la synchronisation multi-appareils comme sécurisée avant correction transactionnelle et tests réels.
