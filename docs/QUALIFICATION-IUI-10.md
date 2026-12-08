# Qualification IUI-10

Verdict : GO — critères automatisés satisfaits sur `cursor/iui-10-address-graph-objects-fd61`.

| Critère | Attendu |
| --- | --- |
| Branche initiale | adressée à la création du workspace |
| Branche, conversation et artefact créés par le runtime | présents dans l'univers, révisions de branche alignées |
| Note système | ne crée pas de conversation |
| Convergence | la branche cible est adressée |
| Redémarrage | `AgentUniverse.restore` retrouve les trois objets |
| `POST /api/branches` | la branche apparaît dans `GET /api/universe` avec son libellé |
| `POST /api/universe` | reste `405` |
| `npm test` | PASS — 58/58 |
| `npm run typecheck` | PASS — code de sortie 0 |

Le checkout `/Users/teka/TKProjets/inference-ui` ne fait pas partie de ce lot.
