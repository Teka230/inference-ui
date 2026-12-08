# IUI-5C — Agent-Native Universe

Statut : intention humaine figée, transmise pour implémentation le 8 décembre 2026 (Europe/Paris).
Base : `3cfa49fd78e6afa84d53d9a75a29e12a57d91303` (`feat/iui-3-projection-explorer`).
Ne pas réécrire cette intention. Les écarts d'implémentation se justifient dans les ADR et le rapport de qualification.

## Réorientation

Inference UI évolue vers un protocole d'interaction avec un environnement agent-native. Ce n'est pas une bibliothèque de composants génératifs, ni un produit graphique autonome.

L'environnement est un espace de travail que l'humain et les agents observent, manipulent et font évoluer. CodPets, une application indépendante ou un MCP App peuvent héberger cet univers. Aucun hôte n'en est l'autorité.

Positionnement :

| Technologie | Rôle |
| --- | --- |
| MCP | Donner des capacités à l'agent. |
| A2UI | Permettre à l'agent de décrire une interface. |
| AG-UI | Permettre à l'agent et à l'interface d'échanger. |
| Inference UI | Permettre à l'humain et aux agents de construire et piloter un environnement partagé. |

## 1. Séparer l'univers, son protocole et son hôte

| Couche | Rôle | Hors de son rôle |
| --- | --- | --- |
| Agent Universe | État partagé et persistant : workspace, canvas, fenêtres logiques, surfaces, conversations, outils, artefacts. | Exécuter une inférence, découvrir un catalogue, dessiner une fenêtre système. |
| Inference UI | Protocole et moteur d'interaction. Primitives symétriques. | Gestionnaire de fenêtres, orchestrateur généraliste, fournisseur LLM. |
| Humain | Intention, direction, validation. | — |
| Agents | Exploration, construction, exécution dans les grants. | S'octroyer une permission ou élever son autonomie. |
| Inference Connect | Exécution des inférences. | État du workspace. |
| Inference Registry | Découverte des capacités. | Autorité sur les objets. |
| Hôtes | Présentation et intégration. | Autorité du protocole. |
| Renderers | Projection des surfaces. | Source de vérité. |
| Stockage | Persistance de l'univers. | Décision d'autorisation. |

Une fenêtre Inference UI est un objet logique adressable. Elle n'est pas une fenêtre du système.

## 2. Steering par objet

Le contexte d'une commande est explicite et adressable. On pilote un agent relativement à un objet, pas seulement par un texte de conversation.

Objets cités par le steering produit : Workspace, Simulation, Architecture, Document, Exploration, Branche, Matrice de risques, Surface.

Intentions de steering minimales à reconnaître : approfondir, comparer, corriger. Ce sont des intentions, pas des primitives nouvelles.

Modes d'autonomie : manuel, partagé, autonome.

Le steering se déclenche sans tour de chat.

## 3. Trois niveaux de construction

| Niveau | Pouvoir de l'agent | Dans ce lot |
| --- | --- | --- |
| L1 — Configuration | Configurer une surface existante. | Appliquable dans le grant, après contrôle de révision. |
| L2 — Composition | Construire une interface déclarative. | `SurfaceDescriptor` `declarative` existant. Pas de nouveau renderer. |
| L3 — Extension | Proposer un outil ou composant exécutable : comportement, déclencheurs, connexions aux données, actions autorisées. | Proposition inspectable uniquement. Aucun code généré n'est exécuté. |

L3 reprend la suite naturelle de Prompt Light : un manifeste (`name`, `purpose`, `surfaces`, `actions`, `data`, `invariants`, déclencheurs), pas un runtime Swift et pas une sandbox `code-based`. Le mode `code-based` reste des métadonnées.

## 4. Protocole symétrique

Les mêmes primitives servent l'humain et l'agent. Les permissions diffèrent.

| Primitive | Humain | Agent |
| --- | --- | --- |
| Create | Créer un espace. | Proposer une surface. |
| Modify | Modifier un objet. | Actualiser un tableau dans le grant. |
| Connect | Relier deux objets. | Proposer une source de données. |
| Observe | Consulter un état. | Observer un résultat. |
| Compose | Organiser un workspace. | Composer une interface déclarative. |
| Remove | Retirer un objet. | Demander son retrait. |
| Inspect | Lire identité, révision, provenance, grant. | Idem, sans élargir le grant. |
| Invoke | Déclencher une action déjà autorisée. | Idem, jamais hors grant. |
| Subscribe | Suivre un objet. | Idem, sans devenir une permission d'écriture. |
| Checkpoint | Figer une décision et restituer le contrôle. | Demander un checkpoint. Ne peut pas le clôturer en élevant son autonomie. |

## Mission

Auditer les acquis IUI-1, IUI-2 et IUI-3. Introduire les primitives qui permettent aux agents de construire et modifier leur environnement. Préserver les contrats qualifiés. Aucune refonte non justifiée.

Priorité exécutable : créer, observer et modifier des surfaces et des objets adressables, avec steering, autorité et rejet d'une révision obsolète.

Définir le contrat des dix primitives. Ne pas simuler une primitive dont la dépendance n'existe pas : la déclarer, la refuser explicitement, et l'écrire dans le rapport.

## Acquis à préserver

Déjà qualifiés dans ce dépôt :

- Quatre objets fondamentaux, cardinalité N:M : `InteractionGraph`, `InferenceRunReference`, `SurfaceReference`, `ArtifactReference` (ADR-001).
- `chat_turn` est un `InteractionNodeKind` parmi d'autres (ADR-002).
- Trois modes de surface : `component-based`, `declarative`, `code-based` (ADR-003).
- Journal append-only, révision optimiste, replay sans effet externe (ADR-004, INV-08, INV-09).
- Branche logique distincte d'une session provider (ADR-005, INV-10).
- `RegistryBridge` et `ConnectBridge` sans dépendance npm et sans autorité concurrente (ADR-006).
- Store SQLite (ADR-007).
- Projection DAG en lecture seule et Explorer loopback (ADR-008).
- Invariants INV-01 à INV-10 dans `docs/CONTRACTS.md`.
- API déjà là : `createBranch`, `recordInteraction`, `createSurface`, `mutateSurface`, `replay`, `traceProvenance`.
- Garde actuelle : `expectedSurfaceRevision`, `STALE_SURFACE_UPDATE`, `REVISION_CONFLICT`.

La couche adressable référence ces objets. Elle ne les recopie pas et ne les remplace pas.

Ne pas modifier `explorer/` ni `examples/explorer-demo.ts`.

## Objets adressables

Introduire un registre extensible. Chaque entrée a :

- identité stable ;
- type ;
- révision ;
- provenance ;
- périmètre d'autorité.

Types de ce lot :

| Type | Ancrage |
| --- | --- |
| `workspace` | Nouvel agrégat. Possède un graphe existant. Ne devient pas un second moteur. |
| `canvas` | Groupe logique de surfaces. Pas un pixmap. |
| `window` | Viewport logique vers un canvas ou une surface. Pas une fenêtre OS. |
| `surface` | Référence l'identifiant et la révision de `SurfaceReference`. |
| `conversation` | Vue adressable des nœuds `chat_turn` d'une branche. Pas un second historique. |
| `branch` | Référence la `Branch` existante. Une exploration est une branche. |
| `tool` | Référence opaque de capacité (`profileRef` / identifiant Registry). Pas une implémentation d'outil. |
| `artifact` | Référence l'`ArtifactReference` existante. |
| `selection` | Partie d'une surface : identifiant stable, surface parente, sélecteur déclaratif (pointeur ou slot), révision de la surface au moment de la sélection. |

`Simulation`, `Architecture`, `Document` et `Matrice de risques` sont des rôles ou des `surfaceKind` / `artifactKind` extensibles, pas des types fermés du protocole.

## Primitives

Enveloppe commune, applicable sans `chat_turn` :

- identité de l'acteur (`Actor` existant : `user | agent | system | runtime`) ;
- objet ou branche ciblée ;
- intention ;
- action (`create | modify | connect | observe | compose | remove | inspect | invoke | subscribe | checkpoint`) ;
- révision attendue ;
- références de contexte ;
- politique d'autorisation ;
- identifiant de corrélation ;
- niveau de construction quand l'action construit quelque chose (`configuration | composition | extension`).

Effets honnêtes dans ce lot :

| Primitive | Implémenter | Laisser déclaré |
| --- | --- | --- |
| Create | Workspace, branche d'exploration, canvas, fenêtre logique, surface, sélection, artefact de proposition. | Création d'un processus ou d'une fenêtre OS. |
| Observe | Lecture de l'objet et de sa révision, sans mutation. | — |
| Modify | Patch de surface ou d'objet si la révision attendue est actuelle. Cible possible : sélection. | — |
| Inspect | Identité, type, révision, provenance, grant effectif. S'appuyer sur `traceProvenance`. | — |
| Compose | Réorganiser les surfaces d'un canvas via descripteurs déclaratifs existants. | Nouveau layout engine. |
| Connect | Lien local typé entre deux objets adressables. | Source de données live, nouveau connecteur, appel Inference Connect. Une proposition de source reste une proposition. |
| Remove | Demande. Le retrait effectif suit une décision humaine. | Suppression silencieuse par un agent. |
| Invoke | Action locale déjà autorisée, ou adaptateur agent simulé. | Appel réseau, LLM, outil réel. |
| Subscribe | Abonnement en processus sur l'objet, au-dessus des listeners existants. | Bus réseau, webhook, persistance d'abonnement hors journal. |
| Checkpoint | Enregistrement qui bloque l'application d'une action sensible et attend une décision humaine. | Importer Agent Governance Plane, recopier ses vitesses, ou laisser l'agent clôturer le checkpoint en sa faveur. |

Toute primitive non exécutée retourne un refus typé (`unavailable` ou `declared-only`), sans succès fictif.

## Autorité

Modes : `manual`, `shared`, `autonomous`.

Un grant lie un acteur, un objet, une action et un périmètre. Une permission de surface n'est pas une permission de workspace.

| Mode | Application |
| --- | --- |
| `manual` | L'agent peut proposer. Seul l'humain applique. |
| `shared` | L'agent applique les actions non sensibles explicitement grantées sur cet objet. |
| `autonomous` | L'agent applique les actions listées dans le grant. Le grant reste la borne. |

Actions sensibles, même en mode autonome, sauf grant humain explicite sur cet objet et cette action : création d'une surface proposée par un agent, `connect` vers une source de données, `remove`, proposition L3, changement d'autonomie.

Règle absolue : un acteur `agent` ne peut pas créer un grant qui élargit son mode, ses actions ou son périmètre. La tentative est un événement rejeté, sans changement d'état.

Les propositions d'agent sont inspectables avant application.

Ne pas importer `Tools/AgentGovernancePlane`. En retenir seulement : l'autonomie est décidée avant l'action, un checkpoint bloque, une instruction libre ne change pas la route, le worker ne s'accorde pas de budget, le journal est la source et l'état compilé n'est qu'une projection.

Prompt Light (`Experiments/PromptLight-recovered/PromptLight`) : le runtime ne transforme pas encore un prompt en UI native. Le prochain contrat imaginé est un `AppManifest`. Ici, ce manifeste est la proposition L3, non exécutée.

Inference Connect reste l'autorité d'exécution. Inference Registry reste l'autorité de découverte. Aucun nouveau fournisseur LLM.

## Adaptateur agent simulé

Fournir un adaptateur déterministe qui émet des propositions préécrites.

Marquer chaque résultat :

- `simulated` : texte, proposition ou déclencheur produit par l'adaptateur, sans modèle ;
- `qualified` : décision du runtime (autorisation, révision, isolation, replay, refus).

Le scénario de qualification ne doit pas exiger Ollama, Codex, Cursor, Gemini ni un réseau.

## Scénario de qualification

Un seul test automatisé, plus un exemple exécutable sans service externe.

1. Créer un workspace avec deux explorations indépendantes (deux branches).
2. Un agent simulé propose une surface de comparaison.
3. L'utilisateur autorise sa création.
4. La surface est un objet adressable (identité, type, révision, provenance, périmètre).
5. L'utilisateur sélectionne une partie de la surface.
6. Une instruction ciblée, sans tour de chat, modifie cette partie.
7. L'autre exploration continue indépendamment.
8. Une modification portant la révision d'avant l'étape 6 est rejetée. L'état courant reste celui de l'étape 6.
9. Rejouer le journal reconstruit le même état et n'appelle aucune action externe. Le compteur de l'adaptateur simulé ne bouge pas au replay.

Compléments obligatoires dans le même test :

- un agent qui s'accorde un grant plus large est rejeté ;
- une proposition en mode manuel n'est pas appliquée tant que l'humain ne l'autorise pas ;
- la branche sœur ne voit pas la surface ni la sélection de l'autre exploration.

## Livrables

- Contrats versionnés, additifs. `inference-ui/v1` et les événements existants restent rejouables.
- ADR nouveaux (ne pas réécrire ADR-001 à ADR-008) : séparation univers / protocole / hôte ; objets adressables et steering ; autorité, niveaux de construction, primitives partielles.
- Tests, dont le scénario ci-dessus, sans affaiblir les tests IUI-1 à IUI-3.
- Exemple déterministe.
- `docs/QUALIFICATION-IUI-5C.md` : verdict GO ou NO GO, commandes, ce qui est qualifié, ce qui est simulé, primitives seulement déclarées, risques.
- Mise à jour courte de `README.md` et de `docs/CONTRACTS.md` pour les ajouts. Conserver les invariants INV-01 à INV-10.
- Section courte dans `docs/OSS-REFERENCES.md` : MCP, A2UI, AG-UI, Inference UI. Ne pas transformer ce document en manifeste.

## Validation

Depuis ce worktree :

```sh
npm test
npm run typecheck
node --experimental-strip-types examples/<exemple-iui-5c>.ts
```

Zéro dépendance npm nouvelle. TypeScript effaçable (`--experimental-strip-types`). Node >= 22.16.

Commit sur `codex/iui-5c-agent-native-universe`. Ne pas pousser. Ne pas ouvrir de pull request.

## Interdits

- Toucher le checkout primaire `/Users/teka/TKProjets/inference-ui` (branche `feat/iui-3b-explorer-qualification`, qualification Explorer non commitée).
- Modifier `inference-connect`, `inference-registry`, Agent Governance Plane, Prompt Light, CodPets.
- Stash, reset, checkout ou commit dans le checkout primaire.
- Transformer Inference UI en gestionnaire de fenêtres, orchestrateur ou fournisseur LLM.
- Faire réussir une primitive non implémentée.
- Confondre comportement simulé et comportement qualifié.
