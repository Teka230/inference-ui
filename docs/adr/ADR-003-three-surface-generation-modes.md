# ADR-003 — Trois modes distincts pour le contrat Surface

- **Statut** : Accepté (IUI-1)

## Contexte

Les surfaces interactives peuvent provenir de composants hôtes préexistants, d'une spécification déclarative (type A2UI), ou de code généré exécuté en sandbox. Figer un seul mécanisme dès IUI-1 enfermerait l'architecture ; mélanger déclaratif et code généré créerait un risque de sécurité et de contrat.

## Décision

`SurfaceReference` porte un `mode: 'component-based' | 'declarative' | 'code-based'` et un `SurfaceDescriptor` en union discriminée stricte :

1. `component-based` : `{ mode: 'component-based', componentId, props }`
2. `declarative` : `{ mode: 'declarative', dialect, spec }`
3. `code-based` : `{ mode: 'code-based', runtime, sandboxPolicy, entryRef, digest? }`

La validation fermée (`validateSurfaceDescriptor`) interdit tout mélange de champs entre modes, et le réducteur interdit de muter le `mode` d'une surface existante. Aucun renderer ni sandbox d'exécution n'est implémenté dans IUI-1.

## Conséquences

- Les trois modes cohabitent dans une même branche sans couplage à un framework UI.
- La distinction entre interface déclarative et code généré est garantie au niveau des contrats et des tests négatifs.
