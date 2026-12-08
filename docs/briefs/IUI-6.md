# IUI-6 — Steering contextuel et autonomie

Statut : intention humaine figée, transmise le 8 décembre 2026 (Europe/Paris).
Base : `4f0a1b2` sur `codex/iui-5d-persistent-universe`.
Ne pas réécrire cette intention.

## Place dans la suite

IUI-5C a qualifié les primitives en mémoire. IUI-5D a rendu l'univers durable. IUI-6 ne refait ni l'un ni l'autre.

Aujourd'hui, `steer()` est une garde ponctuelle. Le mode vit sur le grant. L'intention (`deepen`, `compare`, `correct`) n'est qu'une chaîne. Une action sensible est refusée, pas suspendue. Rien ne dit : cet agent est piloté relativement à cet objet, avec cette intention et ce plafond d'autonomie, et ce pilotage survit au redémarrage.

## Décision

Un steering est un objet durable. Il ne crée pas de permission. Il borne l'usage d'un grant déjà émis par un humain.

Un humain l'ouvre. Il désigne :

- l'agent piloté ;
- l'objet cible et la révision attendue ;
- l'intention typée : `deepen`, `compare` ou `correct` ;
- le mode demandé : `manual`, `shared` ou `autonomous` ;
- les références de contexte ;
- un identifiant de corrélation.

L'ouverture n'est pas un tour de chat.

Le mode demandé ne peut pas dépasser le mode du grant sur cet objet. Une intention ne donne aucune action nouvelle. Un agent ne peut pas ouvrir un steering, élever son mode, changer l'intention pour élargir son périmètre, ni s'accorder un grant.

| Mode effectif | Effet sur l'agent |
| --- | --- |
| `manual` | L'action devient une proposition rattachée au steering. Elle n'est pas appliquée. |
| `shared` | L'agent applique les actions non sensibles déjà présentes dans le grant, sur l'objet cible seulement. |
| `autonomous` | Même borne d'actions et d'objet. Le plafond est le grant, pas le mot autonome. |

Actions sensibles, même en mode autonome : `remove`, `connect`, création d'une surface proposée par l'agent, extension L3, changement de mode ou de grant. Elles ouvrent un checkpoint. L'agent ne le clôt pas. Tant qu'il est ouvert, une nouvelle action de l'agent sur ce steering est refusée. Le humain reprend ou rejette. La reprise n'élève pas le mode.

`connect` live, moteur de layout, invocation réseau et abonnement durable restent `DECLARED_ONLY`. Le checkpoint de steering est le seul flux de contrôle ajouté. Ne pas importer Agent Governance Plane.

## Durabilité

Réutiliser le journal `universe_events` si l'audit confirme qu'un nouveau kind suffit. Ne pas créer un second stockage. Ne pas bump `user_version` sans une vraie migration.

Après fermeture du processus :

- le steering revient avec le même objet, la même intention, le même mode et le même checkpoint ;
- un grant révoqué bloque le steering ;
- le redémarrage n'ajoute ni action, ni objet, ni mode ;
- le replay ne rappelle pas l'adaptateur et ne crée pas de `chat_turn`.

Une révision cible périmée refuse l'ouverture et l'application, sans écraser l'état.

## Scénario

1. Deux explorations existent dans un workspace persisté.
2. Un humain accorde à un agent un grant `modify` partagé sur une sélection.
3. Il ouvre un steering `correct` sur cette sélection, sans tour de chat.
4. L'agent applique une modification autorisée.
5. L'agent tente d'élever le mode ou de s'accorder un grant : refus, état inchangé.
6. L'agent tente une action sensible : checkpoint, rien n'est appliqué.
7. L'autre exploration continue sans voir ce steering.
8. Le processus se ferme et un nouveau processus restaure le steering.
9. Le mode restauré n'est pas plus haut. L'action hors grant reste refusée. Le checkpoint ouvert le reste jusqu'à décision humaine.

## Livrables

Branche `codex/iui-6-contextual-steering` à partir de `4f0a1b2`.

- ADR-013. Ne pas réécrire ADR-001 à ADR-012.
- Tests du scénario, dont le redémarrage.
- Exemple déterministe en deux processus, sans réseau.
- `docs/QUALIFICATION-IUI-6.md` avec un GO seulement si le scénario et `npm test` / `npm run typecheck` passent.

## Interdits

- Modifier `/Users/teka/TKProjets/inference-ui`.
- Modifier `explorer/`, Inference Connect, Inference Registry, Agent Governance Plane, Prompt Light.
- Refaire les primitives ou le store SQLite hors des événements de steering.
- Committer `docs/briefs/IUI-5C-Q-AND-5D.md`.
- Ouvrir une pull request. Pousser la branche seulement après tests et typecheck verts.
