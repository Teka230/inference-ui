# Rapport de qualification — Vertical Slice E2E des 3 briques (IUI-2B)

- **Date** : 2026-12-07
- **Dépôts impliqués** :
  - `inference-ui` (`feat/iui-1-headless-core`, non commité)
  - `inference-registry` (`main` `3012a91`, intact et non modifié)
  - `inference-connect` (`main` `28556af`, intact et non modifié)
- **Verdict** : **GO (intégration 3 briques + qualification live Ollama `llama3.2:latest`)**

---

## 1. Vérifications exécutées (preuves observées)

| Vérification | Commande | Résultat observé |
| --- | --- | --- |
| Suite de tests complète (IUI-1 + IUI-2 + E2E 3 briques) | `cd /Users/teka/TKProjets/inference-ui && npm test` | **27/27 PASS** (`0` fail, `0` skipped, `428.09 ms`) |
| Exemple headless IUI-1 | `cd /Users/teka/TKProjets/inference-ui && npm run example` | **EXIT 0**, `status: "OK"`, `graphRevision: 33` |
| Exemple IUI-2 Bridges + SQLite | `cd /Users/teka/TKProjets/inference-ui && npm run example:iui2` | **EXIT 0**, `status: "OK"`, `sqliteReloadMatched: true` |
| **Vertical slice live Ollama (`127.0.0.1:11434`)** | `cd /Users/teka/TKProjets/inference-ui && npm run example:live-ollama` | **EXIT 0**, `model: "llama3.2:latest"`, `servedModel: "llama3.2:latest"`, `passiveRegistryEligible: false`, `trustedRegistryEligible: true`, `eventsProcessed: 6`, `outputText: "OK-IUI-LIVE"`, `surfaceText: "OK-IUI-LIVE"`, `sqliteReloadMatched: true` |
| Typecheck TypeScript strict (inclut import statique `inference-connect`) | `tsc --noEmit --strict --target ES2022 --module NodeNext --moduleResolution NodeNext --allowImportingTsExtensions --typeRoots /Users/teka/TKProjets/Platform/CodPets/node_modules/@types src/*.ts examples/*.ts tests/*.test.ts` | **EXIT 0 (`TYPECHECK_OK`)**, `0` erreur |
| Intégrité des dépôts frères | `git -C /Users/teka/TKProjets/inference-registry status --short` & `git -C /Users/teka/TKProjets/inference-connect status --short` | Arbres propres, aucune modification |

---

## 2. Constats techniques relevés lors du branchement réel

1. **Assignabilité zéro-cast avec `inference-connect`** : l’alignement des types de `src/connect-bridge.ts` (`ConnectGenerationUsage`, `ConnectInferenceControls`, `completed` `result | embedding`) permet de passer directement `createExecutionManager(...)` d’`inference-connect` dans `createConnectBridge(runtime, executionManager)` sans aucun cast TypeScript, validé par `tsc --strict`.
2. **Contrainte `contextRefs: []` sur `createOllamaConnector`** : `inference-connect/src/ollama.ts` rejette toute `Invocation` ayant `contextRefs.length !== 0` ; la lignée isolée de branche d’Inference UI doit être passée via `invocation.conversation` (`projectContextSnapshotToConversation`), et non via `contextRefs`.
3. **12 champs obligatoires de `DiscoveryScope` dans `inference-registry`** : `createDiscoveryApi` valide les sources configurées via `discoveryProfile` -> `validateProfile`, qui impose les 12 clés exactes du scope (y compris `engineVersion`, `protocolVersion`, `profileId`, `accountRef`, `sessionRef`, `fingerprint`).
4. **Détection réelle d’un défaut local Ollama sur la machine** : sur `127.0.0.1:11434` (`ollama` `0.40.21`), `/api/tags` liste `qwen2.5-coder:7b`, `llama3.1:8b`, `minicpm-v:latest` et `llama3.2:latest`, mais les trois premiers échouent sur `/api/show` (blob GGUF absent sur disque). `ExecutionManager` + `createOllamaConnector` ont échoué proprement (`failed`) avant toute inférence ; `llama3.2:latest` a complété le flux live de bout en bout.
5. **Note typecheck `inference-registry`** : `inference-registry/src/discovery.ts:59` présente 11 erreurs préexistantes `TS18046` (`'obs' is of type 'unknown'`) sous `tsc --strict` (dépôt sans script `typecheck`). L’import dynamique typé dans les tests/exemples préserve un typecheck strict à 0 erreur dans `inference-ui` tout en exécutant le code réel d’`inference-registry`.

---

## 3. Prouvé vs Non prouvé

- **Prouvé** :
  - Chaîne complète `Inference UI (InteractionRuntime + ContextSnapshot + SurfaceReference + SqliteEventStore)` → `RegistryBridge (HTTP /v1/catalog/search + createDiscoveryApi + ollamaAdapter)` → `ConnectBridge (ExecutionManager + createOllamaConnector)` → **daemon Ollama live `127.0.0.1:11434` (`llama3.2:latest`)** → replay SQLite déterministe sans appel externe.
  - Isolation des branches sœurs vérifiée au niveau HTTP sur `/api/chat` (`SIBLING_B_SECRET_DO_NOT_LEAK` absent du payload envoyé à Ollama, **INV-01**).
  - Refus fail-closed en l’absence de `UsagePolicy` (`0` appel `/api/chat`).
- **Non prouvé** :
  - Connecteur agentique natif (`Codex App Server`, `ACP`) avec approbation HITL concurrente en conditions réelles (en attente d’`IC-4`/`IC-5`/`IC-6` côté `inference-connect`).
  - Tool calling Ollama live (`IC-3E`), embeddings live, ou rendu graphique (IUI-3).
