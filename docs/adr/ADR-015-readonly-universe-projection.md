# ADR-015 — Projection lecture seule de l'univers adressable

- **Statut** : Accepté (IUI-8)

## Contexte

L'Explorer IUI-3 projette un graphe d'interaction. L'AgentUniverse qualifié en IUI-5C à IUI-7 porte des workspaces, objets, grants, steerings, liens et tombes qui ne sont pas visibles dans cette projection.

## Décision

1. `projectUniverse()` lit l'état déjà détenu par `AgentUniverse` et produit une projection déterministe. Elle ne contient ni coordonnées, ni viewport, ni payload de surface.
2. `GET /api/universe` expose cette projection quand un univers est attaché au gateway. Sans univers, la route répond `404`. `POST /api/universe` répond `405` et n'écrit rien.
3. Le panneau client liste les six familles en texte. Il ne crée pas de fenêtre, ne déplace rien et n'envoie aucune commande d'univers.
4. Le graphe reste autorité des commandes Explorer existantes. `runtimeFor()` permet à l'hôte de retrouver le runtime d'un workspace. Une mutation directe de ce runtime n'est pas une écriture d'univers.

## Conséquences

- Un redémarrage de l'Explorer restaure l'univers depuis le journal existant et réaffiche la même projection.
- Une base qui ne contient qu'un graphe IUI-3 continue de s'ouvrir sans panneau d'univers.
- Les sources live, le layout et l'invocation restent hors de ce lot.
