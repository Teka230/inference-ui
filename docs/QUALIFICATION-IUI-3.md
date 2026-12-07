# Rapport de qualification — Projection DAG & Explorateur local (IUI-3)

- **Date** : 2026-12-07
- **Branche** : `feat/iui-3-projection-explorer` dans `/Users/teka/TKProjets/inference-ui`
- **Verdict** : **GO (périmètre IUI-3)**

---

## 1. Vérifications exécutées (preuves observées)

| Vérification | Commande | Résultat observé |
| --- | --- | --- |
| Suite de tests complète (IUI-1 + IUI-2 + IUI-3) | `cd /Users/teka/TKProjets/inference-ui && npm test` | **37/37 PASS** (`0` fail, `0` skipped) |
| Tests projection pure (`src/projection.ts`) | `tests/projection.test.ts` | **4/4 PASS** (déterminisme, isolation workspace, adaptateur React Flow, absence de coordonnées dans les contrats) |
| Tests gateway HTTP/SSE & sécurité (`src/explorer-server.ts`, `explorer/*`) | `tests/explorer-server.test.ts` | **6/6 PASS** (CSP/same-origin/tailles, cycle commandes + OCC + `INV-05/02/07/09`, SSE live, `INV-06` pendant stream, approbation simulée, absence de sinks DOM/JS) |
| Syntaxe client JS | `node --check explorer/app.js` | **EXIT 0 (`APP_JS_SYNTAX_OK`)** |
| Typecheck TypeScript strict | `tsc --noEmit --strict --target ES2022 --module NodeNext --moduleResolution NodeNext --allowImportingTsExtensions --typeRoots /Users/teka/TKProjets/Platform/CodPets/node_modules/@types src/*.ts examples/*.ts examples/support/*.ts tests/*.test.ts` | **EXIT 0 (`TYPECHECK_OK`)**, `0` erreur |
| Smoke launcher `examples/explorer-demo.ts` | Lancement éphémère (`PORT=0`) + `GET /` et `GET /api/projection` | **EXIT 0**, HTTP `200`, `schemaVersion: "graph-projection/v1"` |

---

## 2. Livrables IUI-3

- Projection pure : `src/projection.ts` (`projectGraph`, `projectBranchWorkspace`, `projectToReactFlow`)
- Gateway loopback + SSE : `src/explorer-server.ts` (`createExplorerServer`)
- Interface locale : `explorer/index.html`, `explorer/style.css`, `explorer/app.js`
- Launcher & simulateur : `examples/explorer-demo.ts`, `examples/support/simulated-dispatcher.ts`
- Documentation : `docs/adr/ADR-008-readonly-dag-projection.md`, `docs/QUALIFICATION-IUI-3.md`
- Tests : `tests/projection.test.ts`, `tests/explorer-server.test.ts`

---

## 3. Non prouvé / QA manuelle restante

- **QA navigateur interactive** : les tests prouvent le rendu statique, l'absence de sinks dangereux, le gateway HTTP/SSE et les transitions d'état ; l'inspection visuelle SVG et les interactions souris/clavier dans un navigateur réel (`npm run explorer` sur `http://127.0.0.1:8790`) restent à vérifier manuellement.
- **Renderer A2UI complet & sandbox `code-based`** : volontairement hors périmètre IUI-3 (`declarative` utilise une preview minimale sûre et `code-based` affiche uniquement ses métadonnées).
