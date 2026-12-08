# ADR-009 — Agent Universe, protocole et hôtes

- **Statut** : Accepté (IUI-5C)

## Décision

`AgentUniverse` adresse et autorise des objets au-dessus d'`InteractionRuntime`. Un workspace possède un runtime/graphe existant; surfaces, branches et artefacts restent ceux de ce graphe. Canvas et fenêtres sont des objets logiques. Aucun hôte n'est une autorité et aucune fenêtre OS n'est créée.

Inference UI définit les enveloppes et décisions d'interaction. Les hôtes rendent les objets, Inference Connect exécute, Inference Registry découvre et les renderers projettent. La couche d'adressage n'est pas un second moteur métier.

## Conséquences

Les objets adressables ont identité, type, révision, provenance et grants effectifs. Les références aux surfaces et branches pointent vers les objets du runtime. Le journal de l'univers est une projection append-only qualifiable en processus; la durabilité SQLite des événements du graphe ne couvre pas encore ces événements d'univers.
