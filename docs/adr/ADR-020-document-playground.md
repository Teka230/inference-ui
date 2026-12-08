# ADR-020 — Playground documentaire

- **Statut** : Accepté (IUI-LAB-1)

## Contexte

La question directrice est : si le chat n'était pas l'interface par défaut, quelles autres façons d'interagir avec un modèle existeraient ? Le moteur sait déjà isoler deux branches. L'Explorer montre le graphe. Il manquait une page où le document reste la lecture.

## Décision

1. Le Playground est une page distincte de l'Explorer. Il lit et commande le `InteractionRuntime` existant. Il n'ajoute pas d'objet, de permission ni de checkpoint.
2. Un document est une surface déclarative dont l'état porte des paragraphes identifiés. Explorer un passage crée une branche interne, y enregistre le texte du passage, puis écrit le résultat sur une autre surface.
3. La page ne nomme pas les branches. Elle affiche le paragraphe, puis le résultat à côté. Le texte du paragraphe n'est pas réécrit.
4. Deux passages explorés restent deux contextes. Le snapshot de chacun exclut l'exploration voisine.

## Conséquences

`npm run playground` ouvre la page sur `127.0.0.1:8791`. L'Explorer reste la vue technique du graphe. Les prochains usages du Playground diront si une primitive manque.
