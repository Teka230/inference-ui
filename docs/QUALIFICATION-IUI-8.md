# Qualification IUI-8

Verdict : GO — critères automatisés satisfaits sur `cursor/iui-8-universe-explorer-fd61`.

| Critère | Attendu |
| --- | --- |
| Projection déterministe sans coordonnées | `projectUniverse()` deux fois de suite, aucun `x`, `y`, `position`, `width` ou `height` |
| Six familles visibles | workspaces, objets, grants, steerings, liens, tombes |
| Checkpoint ouvert non exécuté | le steering de démonstration reste `open/remove` |
| `GET /api/universe` sans écriture | longueur du journal et révisions inchangées |
| `POST /api/universe` | `405 read_only` |
| Univers absent | `capabilities.universe = false` et `404` |
| Checkout Explorer d'origine | les fichiers non commités de `/Users/teka/TKProjets/inference-ui` restent en place |
| `npm test` | PASS — 54/54 |
| `npm run typecheck` | PASS — code de sortie 0 |
| Syntaxe du client | PASS — `node --check explorer/app.js` |

Le panneau est une liste. Il ne gère pas de fenêtres. La vérification navigateur interactive n'est pas comprise dans les tests HTTP.
