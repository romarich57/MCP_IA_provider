# Sécurité

## Signaler une faille

Utilise l'onglet **Security → Report a vulnerability** du dépôt GitHub. N'ouvre pas de ticket public.

## Ce qui est protégé

**Accès local.** Le daemon écoute uniquement sur `127.0.0.1`. Il vérifie `Host` et `Origin` contre le DNS rebinding. L'IPC demande un jeton aléatoire, dans un fichier lisible par toi seul. Le tableau de bord s'ouvre avec un lien à usage unique, valable une minute, échangé contre un cookie `HttpOnly` et `SameSite=Strict`. Chaque action demande un jeton CSRF, et la CSP interdit tout script externe.

**Identifiants.** Les jetons d'abonnement ne sont jamais lus, copiés ni enregistrés : chaque CLI officiel gère sa connexion. Aucune clé API n'est demandée ni stockée. Les prompts passent par l'entrée standard, pas par les arguments, qui sont visibles des autres processus. Les secrets reconnaissables sont masqués dans les messages, les erreurs, les sorties de test et les journaux. Les diffs et les tâches que tu écris sont affichés tels quels.

**Lecture seule.** Elle est imposée par le moteur : bac à sable `read-only` pour Codex, outils de lecture seuls pour Claude Code, règles de permission pour OpenCode.

**Codex sous Windows.** Si ta configuration ne choisit pas de bac à sable Windows, l'orchestrateur active le mode `unelevated`, sans quoi Codex ne peut rien écrire. Il isole moins bien le réseau que le mode `elevated`, que tu peux choisir dans `~/.codex/config.toml` ; ton choix est alors respecté.

**Commandes.** Aucune commande ne passe par un shell. Une commande de test demande ton accord, une fois par dépôt et par commande exacte. Les agents OpenCode et Claude Code n'ont pas de shell, sauf si tu l'autorises dans leur profil. Les options des CLIs qui désactivent leurs protections ne sont jamais utilisées.

**Fusion.** L'accord porte sur un commit précis : si le code change ensuite, la fusion est refusée. Si ton outil prend en charge l'élicitation MCP, la question t'est posée directement. Sinon, l'orchestrateur se fie au modèle principal quand il dit avoir ton accord. Pour ne pas dépendre de lui, choisis « Seulement ici » dans Réglages.

**Récursion.** Un sous-agent ne voit aucun outil de l'orchestrateur.

## Ce qui n'est pas protégé

- **Un worktree n'est pas un bac à sable.** Il sépare les modifications, pas les accès.
- **Les tests exécutent du code écrit par un agent**, avec tes droits. Autoriser `npm test` revient à lui faire confiance. Pour un dépôt sensible, utilise une machine virtuelle ou un conteneur.
- Avec « Commandes shell sans bac à sable », un agent OpenCode ou Claude Code peut lire tes fichiers et accéder au réseau.
- Un programme lancé sous ton compte peut lire le jeton du daemon. L'orchestrateur ne protège pas d'une machine déjà compromise.
- Un texte malveillant dans un dépôt peut influencer un agent. Il ne peut ni changer ses permissions ni fusionner, mais il peut fausser une relecture. Relis les diffs.
- Le masquage des secrets repose sur des formats connus. Ce n'est pas une garantie.
- Sous Windows, les fichiers du daemon dépendent des droits de ton dossier utilisateur.
