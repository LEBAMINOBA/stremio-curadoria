# Curadoria do lebaminoba

Addon pessoal do Stremio com duas coisas:

- **Sessão da semana**: um filme escolhido toda segunda-feira da sua watchlist do Letterboxd ou dos filmes que faltam dos seus diretores favoritos. Não repete por 26 semanas.
- **Mais de [diretor]**: uma fileira para cada um dos seus 3 diretores mais curtidos no Letterboxd, só com os filmes que você ainda não viu, dos mais conhecidos para os menos.

## Como funciona

Um GitHub Action roda toda segunda às 08:17 (horário de Brasília). Ele lê seus filmes pelo seu addon do Letterboxd, busca as filmografias no Wikidata e publica arquivos estáticos no GitHub Pages. O Stremio lê esses arquivos como um addon normal.

- Segredo necessário: `LB_BASE`, o link do seu addon do Letterboxd (no Stremio: Addons → Letterboxd → Compartilhar Addon).
- Para atualizar na hora: aba **Actions** → **Atualizar curadoria** → **Run workflow**.
- Para mudar o número de diretores ou de filmes por fileira, edite as constantes no começo de `core.js`.

## Limitações

- "Já visto" considera os filmes que você **curtiu** e o seu **diário** no Letterboxd. Um filme que você viu, não curtiu e não registrou no diário pode aparecer.
- O Stremio guarda a lista de fileiras de quando o addon foi instalado. Se um diretor sair do top 3 (por exemplo, quando você já viu todos os filmes dele), reinstale o addon para ver a fileira nova.
