# Écrire un workflow

Place un fichier dans `.orchestrator/workflows/<nom>.yaml`, à la racine de ton dépôt. Il remplace un workflow fourni qui porte le même nom.

```yaml
name: avec-double-relecture
version: 1
description: Deux relecteurs en parallèle.

execution:
  maxReviewRounds: 3 # relectures par tâche
  maxConcurrentAgents: 2
  autoMerge: false
  continueOnNonCriticalFailure: true

steps:
  - id: implement
    action: execute
    role: coder
  - id: test
    action: run-tests
  - id: securite
    action: review
    role: reviewer
    instructions: Concentre-toi sur la sécurité.
    dependsOn: [test]
    condition: '!test.failed'
  - id: qualite
    action: review
    role: reviewer
    dependsOn: [test]
    condition: '!test.failed'
  - id: correct
    action: correct
    dependsOn: [securite, qualite]
    condition: securite.requiresChanges || qualite.requiresChanges || test.failed
    repeatFrom: test
  - id: validate
    action: validate
  - id: integrate
    action: merge
    requiresApproval: true
```

| Action      | Effet                                                                                                                                             | Champs pour `condition`         |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| `plan`      | Découpe l'objectif en tâches. Première étape seulement.                                                                                           |                                 |
| `execute`   | Lance le développeur. Une seule par workflow.                                                                                                     | `commit`                        |
| `run-tests` | Lance `setup` puis `command`, ou les commandes données au lancement.                                                                              | `executed`, `passed`, `failed`  |
| `review`    | Relit un commit précis, en lecture seule.                                                                                                         | `requiresChanges`, `issueCount` |
| `correct`   | Envoie les problèmes au développeur, dans sa session. `repeatFrom` reprend la suite.                                                              | `commit`                        |
| `validate`  | Vérifie que relectures et tests portent bien sur la version actuelle.                                                                             | `tested`                        |
| `merge`     | Attend ton accord. La fusion automatique demande `autoMerge: true`, `requiresApproval: false`, des tests réussis **et** le réglage correspondant. | `merged`                        |

- Sans `dependsOn`, une étape suit la précédente. Des étapes aux mêmes dépendances tournent en parallèle.
- Une condition accepte `etape.champ`, `!`, `==`, `!=`, `&&` et `||`. Elle ne peut pas exécuter de code.
- Une tâche qui dépend d'une autre part de son travail validé, même s'il n'est pas encore fusionné.
- Après la limite de relectures, la tâche est marquée bloquée, son worktree est gardé et les tâches indépendantes continuent.
