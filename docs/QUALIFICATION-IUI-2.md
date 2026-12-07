# Rapport de qualification — Inference UI (IUI-2)

- **Date** : 2026-12-07
- **Branche isolée** : `feat/iui-1-headless-core` dans `/Users/teka/TKProjets/inference-ui` (aucun remote, aucun push, aucun merge)
- **Verdict** : **GO (périmètre IUI-2)**

---

## 1. Vérifications exécutées (preuves observées)

| Vérification | Commande | Résultat observé |
| --- | --- | --- |
| Suite de tests complète (IUI-1 + IUI-2) | `cd /Users/teka/TKProjets/inference-ui && npm test` | **25/25 PASS** (`0` fail, `0` skipped, `309.52 ms`) |
| Exemple headless IUI-1 | `cd /Users/teka/TKProjets/inference-ui && npm run example` | **EXIT 0**, `status: "OK"`, `graphRevision: 33`, `chatTurnNodesCount: 0` |
| Exemple intégration IUI-2 (Bridges + SQLite) | `cd /Users/teka/TKProjets/inference-ui && npm run example:iui2` | **EXIT 0**, `status: "OK"`, `registryCandidateEligible: false`, `registryQualifiedEligible: true`, `projectedHistoryPairs: 1`, `finalRunStatus: "completed"`, `artifactsAttached: 1`, `rejectedStaleSurfaceUpdates: 1`, `sqliteReloadMatched: true`, `bridgeCallsDuringSqliteReplay: 0` |
| Typecheck TypeScript strict | `tsc --noEmit --strict --target ES2022 --module NodeNext --moduleResolution NodeNext --allowImportingTsExtensions --typeRoots /Users/teka/TKProjets/Platform/CodPets/node_modules/@types src/*.ts examples/*.ts tests/*.test.ts` | **EXIT 0 (`TYPECHECK_OK`)**, `0` erreur |
| Non-modification des dépôts frères | `git -C /Users/teka/TKProjets/inference-registry status --short` & `git -C /Users/teka/TKProjets/inference-connect status --short` | Arbres propres (`main` intacts, aucune modification) |

---

## 2. Livrables IUI-2 vérifiés

| Module / Fichier | Rôle | Tests associés |
| --- | --- | --- |
| `src/registry-bridge.ts` | Pont lecture seule vers Inference Registry (`POST /v1/catalog/search` et `POST /v1/match`, fail-closed non-loopback, `verifyProfileEligible`) | `tests/registry-bridge.test.ts` (3 tests PASS) |
| `src/connect-bridge.ts` | Projecteur de contexte `IC-3C2` (paires alternées, `128` msgs / `262 144` octets UTF-8, INV-01) + `ConnectBridge` (start, stream, approbation sans fabrication locale, interrupt, reconcile, INV-06, release, INV-09) | `tests/connect-bridge.test.ts` (3 tests PASS) |
| `src/sqlite-store.ts` & `src/node-sqlite.d.ts` | Event store SQLite natif (`node:sqlite`), tables `STRICT`, WAL, checksums SHA-256, `expectedLastSeq` OCC (`REVISION_CONFLICT`), checkpoints et replay vérifié | `tests/sqlite-store.test.ts` (3 tests PASS) |
| `docs/adr/ADR-006-*`, `ADR-007-*`, `docs/IUI-2-BRIDGES-AND-STORE.md`, `examples/iui2-bridges-and-sqlite.ts` | Architecture documentée + scénario bout-en-bout exécutable | `npm run example:iui2` |

---

## 3. Non prouvé / Hors périmètre IUI-2

- **Exécution réelle de bout en bout contre les serveurs/adapters live** : `ConnectBridge` est qualifié contre des ports fixture en mémoire conformes au contrat `inference-connect`, et `RegistryBridge` contre un serveur HTTP loopback éphémère (`127.0.0.1`) conforme aux endpoints `IR-1` / `IR-4C` — aucun modèle LLM réel ni processus `inference-registry` / `inference-connect` externe n'a été lancé.
- **Note `node:sqlite`** : Node 22.23.3 émet un avertissement `ExperimentalWarning` lors de l'import de `node:sqlite`.
- **Rendu graphique** : toujours hors périmètre (aucun renderer A2UI, sandbox de code, MCP server ni React Flow).
