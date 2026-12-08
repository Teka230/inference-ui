# ADR-017 — Adressage des branches, conversations et artefacts du graphe

- **Statut** : Accepté (IUI-10)

## Contexte

IUI-9 aligne les surfaces adressables sur le graphe. Une branche, une conversation ou un artefact créé par le même runtime restait absent de l'univers.

## Décision

1. `branch_created`, `branch_converged` et la branche initiale du workspace deviennent des objets `branch`. Leur révision, leur nom et leur statut suivent le graphe dans la même transaction. Une tombe déjà posée reste une tombe.
2. Seul un `chat_turn` ouvre ou met à jour `conversation:<branche>`. Une note système ne crée pas de conversation. La liste reprend les tours présents dans le graphe.
3. `artifact_attached` adresse l'artefact par son identifiant, avec son titre et sa branche. Le contenu reste dans le graphe.
4. Aucune route d'écriture n'est ajoutée. `POST /api/universe` reste refusé. Le suivi ne crée pas de fenêtre.

## Conséquences

- Le redémarrage refuse une branche adressable dont la révision diverge, un artefact sans objet de graphe, ou une conversation qui cite un tour absent.
- Les univers déjà persistés ne reçoivent pas d'objets rétroactifs à la restauration. Seuls les événements ultérieurs sont suivis.
- La projection expose le nom ou le titre comme libellé, sans coordonnées.
