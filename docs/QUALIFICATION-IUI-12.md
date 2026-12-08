# Qualification IUI-12

Verdict : GO pour les critères IUI-12 sur `cursor/iui-12-steering-checkpoint-fd61`.

| Critère | Attendu |
| --- | --- |
| Reprise humaine | décision journalisée, action suspendue non exécutée |
| Refus | décision journalisée, action suspendue non exécutée |
| Double validation | un seul événement `steering_checkpoint_decided`, second appel `INVALID_CHECKPOINT` |
| Checkpoint périmé | `STALE_CHECKPOINT` si la cible a changé depuis l'ouverture du checkpoint |
| Redémarrage | décision et non-exécution conservées |
| Invocation d'outil | `DECLARED_ONLY` |
| Tests IUI-12 | PASS — reprise, refus, double décision, checkpoint périmé, redémarrage, `DECLARED_ONLY` |
| `npm test` | 61 tests PASS. `tests/ecosystem-e2e.test.ts` ne charge pas : le checkout `inference-connect` est au milieu d'une fusion et `src/contracts.ts` contient des marqueurs de conflit. Ce blocage est hors de ce lot. |
| Typecheck des sources Inference UI | PASS hors des fichiers qui importent ce `inference-connect` non fusionné |

Le checkout `/Users/teka/TKProjets/inference-ui` ne fait pas partie de ce lot.
