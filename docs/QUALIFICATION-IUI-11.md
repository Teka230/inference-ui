# Qualification IUI-11

Verdict : GO — critères automatisés satisfaits sur `cursor/iui-11-address-tools-fd61`.

| Critère | Attendu |
| --- | --- |
| Run avec profil | un outil opaque `tool:<profileRef>` retient ce run |
| Second run du même profil | le même outil, sans doublon |
| Run sans profil | aucun outil |
| `invoke` | refus `DECLARED_ONLY`, aucun succès |
| Redémarrage | l'outil opaque et ses runs sont restaurés |
| `npm test` | PASS — 59/59 |
| `npm run typecheck` | PASS — code de sortie 0 |

Le checkout `/Users/teka/TKProjets/inference-ui` ne fait pas partie de ce lot.
