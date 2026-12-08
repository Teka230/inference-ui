# Références Open Source étudiées (IUI-1)

Conformément au cadrage IUI-1, aucun de ces projets n'est forké ni ajouté comme dépendance. Ce document consigne les licences vérifiées, les idées architecturales réellement réutilisables et ce qui est volontairement écarté.

| Projet | Source / Organisation | Licence | Éléments réutilisables dans Inference UI | Éléments écartés / Raison du non-fork |
| --- | --- | --- | --- | --- |
| **CaudalFlow** | `caudal-labs/caudalflow` | MIT | Ergonomie conceptuelle de navigation sur canvas infini avec embranchement et fusion de fils d'exploration. | Couplé au modèle conversationnel chat + UI navigateur ; incompatible avec un cœur headless multi-surfaces sans chat obligatoire. |
| **Canvas Chat** | `ericmjl/canvas-chat` | MIT | Parcours arrière du DAG pour dédupliquer les ancêtres avant construction du contexte ; taxonomie extensible de types de nœuds (`InteractionNodeKind`). | Architecture monolithique Python/FastAPI/HTMX orientée UI locale et proxy LiteLLM. |
| **AIbranch** | *AIbranch* (architecture multi-modèles ramifiée, Kim et al.) ; concepts complémentaires `BranchContext`/`BranchFS` | Apache-2.0 (AIbranch) | Découplage entre structure ramifiée logique et changement de fournisseur/modèle d'une branche à l'autre (aligné avec INV-10) ; principe d'isolation stricte des branches sœurs (INV-01). | Implémentation Ruby/Rails couplée à un modèle chat ; primitives OS/FUSE (`BranchFS`) hors périmètre IUI-1. |
| **A2UI** | `a2ui-project/a2ui` (Google) | Apache-2.0 | Séparation nette entre protocole déclaratif de composants et renderer natif ; inspire le mode `declarative` (`dialect: 'a2ui/...'`) de `SurfaceDescriptor`. | Le renderer A2UI et le streaming UI complet sont hors périmètre IUI-1. |
| **AG-UI** | `ag-ui-protocol/ag-ui` (CopilotKit) | MIT | Modèle événementiel typé Agent ↔ Frontend : séparation cycle de vie d'exécution (`RUN_STARTED`/`RUN_FINISHED`), streaming incrémental, interruptions HITL et patches d'état. | Protocole filaire orienté transport web (SSE/WS) et couplé aux conventions CopilotKit ; Inference UI garde ses propres contrats neutres (`InteractionEvent`) compatibles avec Inference Connect. |
| **MCP Apps** | `modelcontextprotocol/ext-apps` (`io.modelcontextprotocol/ui`) | MIT | Convention de surfaces adressables exposables dans des hôtes MCP (`ui://` et dialogue hôte-vue) pour les phases futures (IUI-2+). | Serveur MCP et rendu iframe sandboxé explicitement hors périmètre IUI-1. |
| **React Flow** | `xyflow` | MIT (cœur) / Open-core Pro | Projection visuelle future en lecture/interaction sur un DAG (`nodes` + `edges`) dérivée d'`InteractionGraph`. | Dépendance React/DOM exclue du cœur headless ; le graphe reste strictement indépendant de sa projection visuelle. |

## Positionnement IUI-5C

MCP expose des capacités à l'agent; A2UI décrit une interface déclarative; AG-UI transporte des échanges agent-interface. Inference UI adresse l'environnement partagé et définit comment humain et agents l'observent et le modifient selon des grants. Ces protocoles restent complémentaires; aucun n'est une dépendance d'exécution ou une autorité ajoutée dans ce dépôt.
