# IUI-7 — Effets locaux des primitives

Statut : intention humaine figée, transmise le 8 décembre 2026 (Europe/Paris).
Base : `a709be0` sur `codex/iui-6-contextual-steering`.
Ne pas réécrire cette intention.

## Pourquoi ce lot

IUI-5C a laissé `connect`, `compose`, `remove` et `subscribe` en `DECLARED_ONLY` faute de décision humaine durable. IUI-5D a fourni le journal. IUI-6 a fourni le checkpoint, sans exécuter l'action suspendue.

La reprise d'un checkpoint IUI-6 reste une décision de contrôle : elle ne change pas le mode et n'exécute pas l'action sensible. Ne pas modifier ce contrat.

IUI-7 ajoute les effets locaux que ces dépendances permettent enfin. Il n'ajoute ni source de données live, ni moteur de layout, ni outil réseau, ni bus.

## Effets

Tous passent par le journal `universe_events` existant, dans la même transaction que l'état qu'ils modifient. Pas de second stockage. Pas de changement de `user_version` si un nouveau kind suffit. Le redémarrage reconstruit ces effets sans rappeler d'adaptateur et sans créer de `chat_turn`.

| Primitive | Effet local | Hors effet |
| --- | --- | --- |
| Connect | Lien typé entre deux objets adressables du même workspace. Identité stable, type de lien, révision, provenance. | Appel Inference Connect, source live, réseau. |
| Compose | Ordre déclaratif des surfaces déjà présentes sur un canvas. | Coordonnées, moteur de layout, fenêtres OS. |
| Remove | Tombe persistée. L'historique du graphe n'est pas effacé. | Suppression silencieuse, destruction du workspace ou d'un grant. |
| Subscribe | Abonnement durable : acteur, objet, corrélation. | Bus réseau, webhook, rejeu d'effets externes à la restauration. |
| Invoke | Reste `DECLARED_ONLY`. | Outil réel, modèle, réseau. |

## Autorité

Un humain applique directement connect, compose, remove et subscribe dans le workspace.

Un agent ne les applique que dans un grant actif, sur l'objet nommé, sans élever son mode.

- `manual` : proposition durable, aucun effet.
- `shared` ou `autonomous` : `compose` et `subscribe` peuvent s'appliquer s'ils sont dans le grant et sur l'objet cible. Le mot autonome n'ajoute rien.
- `connect` et `remove` restent sensibles. L'agent les propose. Seul l'humain les autorise, par une décision distincte de la reprise de checkpoint IUI-6. Cette autorisation n'ajoute pas d'action au grant.
- Un agent ne s'accorde pas le grant. Une révision périmée, un objet d'un autre workspace, un objet déjà retiré ou un grant révoqué refusent l'opération sans écrire d'effet partiel.
- Après redémarrage, un lien, un ordre, une tombe et un abonnement reviennent à l'identique. Une autorisation refusée ou absente le reste.

`subscribe` restauré ne notifie pas rétroactivement. Seuls les événements postérieurs à un listener rattaché dans le nouveau processus sont délivrés en mémoire.

## Scénario

1. Un workspace a deux explorations et deux surfaces.
2. Un humain relie localement une surface à un artefact ou à l'autre surface.
3. Il compose l'ordre de ces surfaces sur un canvas.
4. Un agent sans grant tente un retrait : refus.
5. Un agent autorisé propose le retrait d'une surface. Avant la décision humaine, elle reste présente.
6. L'humain autorise. La tombe est posée. L'autre exploration et son historique restent.
7. Un abonnement est enregistré.
8. Le processus se ferme. Un nouveau processus restaure le lien, l'ordre, la tombe et l'abonnement.
9. Aucun listener n'est appelé pendant la restauration. Une action `invoke` reste refusée sans succès fictif.

## Livrables

Branche `codex/iui-7-local-primitives` à partir de `a709be0`.

- ADR-014. Ne pas réécrire ADR-001 à ADR-013.
- Tests du scénario, y compris le redémarrage et l'absence de notification pendant le replay.
- Exemple déterministe en deux processus, sans réseau.
- `docs/QUALIFICATION-IUI-7.md`. GO seulement si le scénario, `npm test` et `npm run typecheck` passent. NO GO sinon, avec le critère manquant.

## Interdits

- Modifier `/Users/teka/TKProjets/inference-ui`.
- Modifier `explorer/`, Inference Connect, Inference Registry, Agent Governance Plane, Prompt Light.
- Changer la sémantique de reprise des checkpoints IUI-6.
- Committer `docs/briefs/IUI-5C-Q-AND-5D.md`.
- Ouvrir une pull request. Pousser la branche après tests et typecheck verts.
