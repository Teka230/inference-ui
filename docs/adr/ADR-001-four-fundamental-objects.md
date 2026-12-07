# ADR-001 — Quatre objets fondamentaux et cardinalité N:M

- **Statut** : Accepté (IUI-1)
- **Décideurs** : Architecture Inference UI

## Contexte

Dans un chatbot classique, l'historique conversationnel, l'appel au modèle, l'interface affichée et le fichier produit sont souvent fusionnés dans une seule entité (« un tour de chat » ou « un message avec pièce jointe »). Cela empêche de faire évoluer une interface sans relancer le LLM, d'exécuter plusieurs inférences sur une même branche, ou de rattacher plusieurs surfaces et artefacts à une même exploration.

## Décision

Inference UI distingue quatre objets fondamentaux aux responsabilités orthogonales :

1. **`InteractionGraph`** (et `Branch` / `InteractionNode` / `InteractionEdge`) : structure DAG causale, historique, provenance et snapshots de contexte.
2. **`InferenceRunReference`** : référence locale d'une exécution réelle pilotée par Inference Connect.
3. **`SurfaceReference`** : interface interactive générée ou préexistante, dotée de son propre cycle de vie et numéro de révision.
4. **`ArtifactReference`** : résultat produit (code, document, image, fichier, donnée) avec digest et provenance.

Aucune relation 1:1 obligatoire n'existe entre ces quatre objets : une branche peut contenir `0..N` surfaces, `0..N` runs et `0..N` artefacts ; un nœud d'interaction peut déclencher `0..N` runs simultanés ; une surface peut muter sans run.

## Conséquences

- Le cœur reste indépendant des renderers et des moteurs d'inférence.
- La traçabilité (`Provenance`) relie chaque objet à sa branche, son nœud d'origine, son événement et éventuellement son run, sans créer d'autorité concurrente.
