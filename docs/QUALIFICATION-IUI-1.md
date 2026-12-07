# Rapport de qualification — Inference UI (IUI-1)

- **Date** : 2026-12-07
- **Branche isolée** : `feat/iui-1-headless-core` dans `/Users/teka/TKProjets/inference-ui` (aucun remote, aucun push, aucun merge)
- **Verdict** : **GO (périmètre IUI-1)**

---

## 1. Vérifications exécutées (preuves observées)

| Vérification | Commande | Résultat observé |
| --- | --- | --- |
| Suite de tests complète | `cd /Users/teka/TKProjets/inference-ui && npm test` | **16/16 PASS** (`0` fail, `0` skipped, `193.78 ms`) |
| Exemple exécutable headless | `cd /Users/teka/TKProjets/inference-ui && npm run example` | **EXIT 0**, `status: "OK"`, `graphRevision: 33`, `chatTurnNodesCount: 0`, `surfaceModes: ["component-based","declarative","code-based"]`, `lateUpdateRejected: true`, `branchAExcludedInSnapB: true`, `replayMatchedRevision: true` |
| Typecheck TypeScript strict | `tsc --noEmit --strict --target ES2022 --module NodeNext --moduleResolution NodeNext --allowImportingTsExtensions --typeRoots /Users/teka/TKProjets/Platform/CodPets/node_modules/@types src/*.ts examples/*.ts tests/*.test.ts` | **EXIT 0 (`TYPECHECK_OK`)**, `0` erreur |
| Non-modification des dépôts frères | `git -C /Users/teka/TKProjets/inference-registry status --short` & `git -C /Users/teka/TKProjets/inference-connect status --short` | Arbres propres (`main` intacts, aucune modification) |

---

## 2. Matrice de qualification des invariants (INV-01 à INV-10)

| Invariant | Mécanisme vérifié | Tests / Preuves | Statut |
| --- | --- | --- | --- |
| **INV-01** | Isolation des branches sœurs dans `resolveAncestors()` et `buildContextSnapshot()` (`CONTEXT_ISOLATION_VIOLATION` + `excludedSiblingBranchIds`) | `tests/graph-and-isolation.test.ts` (`INV-01: sibling branches maintain strict context isolation`) ; `examples/headless-exploration.ts` | **PASS** |
| **INV-02** | Convergence explicite non destructive (`branch_converged` préserve `headNodeId`, nœuds, surfaces, artefacts et statut des sources) | `tests/graph-and-isolation.test.ts` (`INV-02 & INV-07: explicit convergence...`) ; `tests/negative-validation.test.ts` | **PASS** |
| **INV-03** | Évolution indépendante de plusieurs `InferenceRunReference` simultanés | `tests/runtime-and-invariants.test.ts` (`non-chatbot workflow...`, `INV-03 & INV-04...`) | **PASS** |
| **INV-04** | Isolation des pannes par branche et par run | `tests/runtime-and-invariants.test.ts` (`INV-03 & INV-04...`) ; `examples/headless-exploration.ts` | **PASS** |
| **INV-05** | Mutation locale d'une surface sans inférence | `tests/runtime-and-invariants.test.ts` (`INV-05: local surface mutation...`) | **PASS** |
| **INV-06** | Rejet des réponses tardives / mal routées / terminales (`STALE_SURFACE_UPDATE`, `SURFACE_TARGET_MISMATCH`, `TERMINAL_RUN`) | `tests/runtime-and-invariants.test.ts` (`INV-06: late, cross-branch, wrong-surface...`) ; `examples/headless-exploration.ts` | **PASS** |
| **INV-07** | Provenance identifiable sur chaque nœud, branche, surface, run et artefact (`traceProvenance()`) | `tests/graph-and-isolation.test.ts` ; `tests/serialization-and-replay.test.ts` | **PASS** |
| **INV-08** | Contrôle de révision optimiste (`REVISION_CONFLICT`), commits atomiques et `structuredClone` | `tests/runtime-and-invariants.test.ts` (`INV-08, INV-10, & event-driven notifications...`) | **PASS** |
| **INV-09** | Replay pur et déterministe sans effets externes ni notification d'abonnés | `tests/serialization-and-replay.test.ts` (`INV-09: replay is deterministic...`) | **PASS** |
| **INV-10** | Branche logique découplée des sessions natives (`nativeSessionBinding` `none \| ephemeral \| attached`) | `tests/runtime-and-invariants.test.ts` ; `tests/negative-validation.test.ts` | **PASS** |

---

## 3. Livrables produits dans `/Users/teka/TKProjets/inference-ui`

- Contrats & validation : `src/contracts.ts`, `src/validation.ts`
- Moteur graphe, réducteur pur, sérialisation, runtime : `src/graph.ts`, `src/reducer.ts`, `src/serialization.ts`, `src/runtime.ts`, `src/index.ts`
- Audit & documentation : `docs/AUDIT-IUI-1A.md`, `docs/CONTRACTS.md`, `docs/OSS-REFERENCES.md`, `docs/QUALIFICATION-IUI-1.md`
- ADRs : `docs/adr/ADR-001` à `ADR-005`
- Exemple exécutable headless : `examples/headless-exploration.ts`
- Tests (unitaires, intégration headless, négatifs) : `tests/graph-and-isolation.test.ts`, `tests/runtime-and-invariants.test.ts`, `tests/serialization-and-replay.test.ts`, `tests/negative-validation.test.ts`

---

## 4. Non prouvé / Hors périmètre IUI-1

Conformément au périmètre IUI-1, les points suivants ne sont **pas** implémentés ni prouvés à ce stade :
- Exécution réelle d'un LLM ou connexion live avec `inference-connect` / `inference-registry` (les événements d'exécution utilisés dans les tests et l'exemple sont simulés en mémoire).
- Renderer A2UI réel, sandbox d'exécution de code généré (`code-based`), serveur MCP / MCP Apps, ou interface graphique React Flow / Contextual Halo.
- Persistance durable sur disque (SQLite / base événementielle) et transport réseau multi-processus.
- Note d'outillage : `npm run typecheck` suppose qu'un binaire `tsc` et `@types/node` soient disponibles dans l'environnement (absent des `devDependencies` car le dépôt est sans dépendances npm comme `inference-connect` et `inference-registry` ; validé localement via TypeScript `5.9.3` et `@types/node` du workspace).
