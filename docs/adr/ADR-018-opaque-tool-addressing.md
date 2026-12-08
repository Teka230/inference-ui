# ADR-018 — Adressage opaque des profils de run

- **Statut** : Accepté (IUI-11)

## Contexte

Un run enregistré sur le graphe peut nommer un `profileRef`. L'univers sait déjà représenter un outil opaque, mais le suivi du graphe ne le créait pas.

## Décision

1. `inference_run_registered` avec un `profileRef` adresse `tool:<profileRef>` dans la même transaction. L'objet reste `opaque: true` et retient les identifiants des runs qui portent ce profil.
2. Un run sans profil ne crée pas d'outil. Un second run du même profil complète la liste au lieu de dupliquer l'objet.
3. Le suivi n'appelle aucun connecteur et ne transforme pas `invoke`. `invoke` reste un refus `DECLARED_ONLY`.
4. La restauration vérifie la forme opaque et, quand des runs sont cités, qu'ils portent le même profil. Un outil adressé explicitement sans run reste valide.

## Conséquences

- La projection affiche le profil comme libellé, sans secret ni appel réseau.
- Les univers déjà persistés ne reçoivent pas d'outils rétroactifs à l'ouverture.
