# Qualification IUI-9

Verdict : GO — critères automatisés satisfaits sur `cursor/iui-9-explorer-coherence-fd61`.

| Critère | Attendu |
| --- | --- |
| Édition directe du runtime | la révision adressable suit la surface, y compris une tombe |
| Sélection | `surfaceRevision` suit la surface parente |
| Redémarrage | `AgentUniverse.restore` accepte l'état et retrouve la valeur éditée |
| Commande Explorer `POST /surfaces` | la nouvelle surface apparaît dans `GET /api/universe` |
| Commande Explorer `POST /mutate` | la projection et le graphe portent la même révision |
| `POST /api/universe` | reste `405` |
| `npm test` | PASS — 56/56 |
| `npm run typecheck` | PASS — code de sortie 0 |

Le checkout `/Users/teka/TKProjets/inference-ui` ne fait pas partie de ce lot.
