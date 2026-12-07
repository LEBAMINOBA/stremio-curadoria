// Núcleo do gerador. Funciona tanto no Node (GitHub Actions) quanto no navegador.
// Lê seus filmes do addon do Letterboxd, descobre seus diretores favoritos,
// busca a filmografia deles no Wikidata e monta os catálogos estáticos do addon.

const N_DIRETORES = 6;          // quantas fileiras "Mais de ..."
const MIN_NAO_VISTOS = 3;       // diretor só entra se tiver pelo menos isso de filmes não vistos
const ITENS_POR_FILEIRA = 30;
const SEMANAS_SEM_REPETIR = 26; // a sessão da semana não repete nesse intervalo

const espera = (ms) => new Promise((ok) => setTimeout(ok, ms));
const poster = (tt) => `https://images.metahub.space/poster/medium/${tt}/img`;
const slug = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');

export function semanaISO(d) {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dia = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - dia);
  const ano = t.getUTCFullYear();
  const semana = Math.ceil(((t - Date.UTC(ano, 0, 1)) / 86400000 + 1) / 7);
  return `${ano}-W${String(semana).padStart(2, '0')}`;
}

function intervaloDaSemana(d) {
  const ini = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  ini.setUTCDate(ini.getUTCDate() - ((ini.getUTCDay() || 7) - 1));
  const fim = new Date(ini); fim.setUTCDate(fim.getUTCDate() + 6);
  const f = (x) => x.toLocaleDateString('pt-BR', { day: 'numeric', month: 'short', timeZone: 'UTC' }).replace('.', '');
  return `${f(ini)} a ${f(fim)}`;
}

// Gerador pseudoaleatório com semente (mesma semana = mesma escolha)
function rng(seed) {
  let h = 2166136261;
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return () => { h += 0x6D2B79F5; let t = h; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

async function catalogoLetterboxd(fetchFn, base, id) {
  const out = [];
  let skip = 0;
  for (let i = 0; i < 30; i++) {
    const url = `${base}catalog/movie/${id}${skip ? `/skip=${skip}` : ''}.json`;
    const r = await fetchFn(url);
    if (!r.ok) throw new Error(`Letterboxd ${id}: HTTP ${r.status}`);
    const metas = (await r.json()).metas || [];
    out.push(...metas);
    if (metas.length < 100) break;
    skip += metas.length;
  }
  return out;
}

// Todos os filmes que você já viu no Trakt (inclui o que o Stremio registra sozinho).
// Usa só o Client ID do app e o perfil público; não precisa de login.
async function vistosNoTrakt(fetchFn, clientId, usuario) {
  const ids = new Set();
  for (let pagina = 1; pagina <= 50; pagina++) {
    const r = await fetchFn(`https://api.trakt.tv/users/${encodeURIComponent(usuario)}/watched/movies?page=${pagina}&limit=1000`, {
      headers: { 'Content-Type': 'application/json', 'trakt-api-version': '2', 'trakt-api-key': clientId, 'User-Agent': 'curadoria-stremio/1.0' },
    });
    if (!r.ok) throw new Error(`Trakt: HTTP ${r.status}`);
    const itens = await r.json();
    for (const it of itens) if (it.movie?.ids?.imdb) ids.add(it.movie.ids.imdb);
    const total = Number(r.headers?.get?.('x-pagination-page-count') || 1);
    if (!itens.length || pagina >= total) break;
  }
  return ids;
}

async function sparql(fetchFn, q, rotulo) {
  let r;
  for (let tentativa = 1; ; tentativa++) {
    r = await fetchFn('https://query.wikidata.org/sparql?format=json&query=' + encodeURIComponent(q), {
      headers: { 'Accept': 'application/sparql-results+json', 'User-Agent': 'curadoria-stremio/1.0 (addon pessoal)' },
    });
    if (r.ok || tentativa >= 4 || ![429, 500, 502, 503, 504].includes(r.status)) break;
    await espera(tentativa * 5000); // o Wikidata limita consultas seguidas
  }
  if (!r.ok) throw new Error(`Wikidata ${rotulo}: HTTP ${r.status}`);
  await espera(1000);
  return (await r.json()).results.bindings;
}

// filmesRef: IDs do IMDb de filmes desse diretor que você já viu. Usamos vários
// porque às vezes um filme está incompleto no Wikidata.
async function filmografia(fetchFn, nome, filmesRef) {
  // 1) Acha o diretor pelos filmes que você viu: prefere a pessoa cujo nome bate
  //    (em qualquer idioma ou apelido) e, no empate, a que dirigiu mais desses filmes.
  const nomeSeguro = nome.replace(/["\\]/g, '');
  const qDiretor = `SELECT ?d (COUNT(DISTINCT ?ref) AS ?n) (MAX(?m) AS ?bate) WHERE {
    VALUES ?refId { ${filmesRef.slice(0, 8).map((id) => `"${id}"`).join(' ')} }
    ?ref wdt:P345 ?refId; wdt:P57 ?d.
    BIND(IF(EXISTS { ?d rdfs:label|skos:altLabel ?l FILTER(STR(?l) = "${nomeSeguro}") }, 1, 0) AS ?m)
  } GROUP BY ?d ORDER BY DESC(?bate) DESC(?n) LIMIT 1`;
  const achado = await sparql(fetchFn, qDiretor, `${nome} (diretor)`);
  if (!achado.length) return [];
  const qid = achado[0].d.value.split('/').pop();

  // 2) Todos os longas dessa pessoa com ID do IMDb
  const qFilmes = `SELECT DISTINCT ?imdb ?nome ?data ?sl WHERE {
    ?f wdt:P57 wd:${qid}; wdt:P345 ?imdb; wikibase:sitelinks ?sl.
    VALUES ?tipo { wd:Q11424 wd:Q93204 wd:Q202866 wd:Q24869 }
    ?f wdt:P31 ?tipo.
    FILTER NOT EXISTS { ?f wdt:P31 wd:Q24862 }
    FILTER(STRSTARTS(?imdb, "tt"))
    OPTIONAL { ?f wdt:P577 ?data }
    SERVICE wikibase:label { bd:serviceParam wikibase:language "pt-br,pt,mul,en". ?f rdfs:label ?nome. }
  }`;
  const linhas = await sparql(fetchFn, qFilmes, `${nome} (filmes)`);
  const porId = new Map();
  for (const b of linhas) {
    const id = b.imdb.value;
    const ano = b.data ? Number(b.data.value.slice(0, 4)) : null;
    const atual = porId.get(id);
    if (!atual) porId.set(id, { id, nome: b.nome.value, ano, sl: Number(b.sl.value) });
    else if (ano && (!atual.ano || ano < atual.ano)) atual.ano = ano;
  }
  return [...porId.values()];
}

// diretoresFixos: nomes usados na última versão do manifest. Eles são mantidos
// enquanto tiverem filmes não vistos, porque o Stremio guarda a lista de fileiras
// de quando o addon foi instalado (trocar um diretor pede reinstalar o addon).
export async function gerar({ fetchFn, lbBase, trakt = null, agora = new Date(), historico = [], diretoresFixos = [], log = () => {} }) {
  const [curtidos, diario, watchlist] = await Promise.all([
    catalogoLetterboxd(fetchFn, lbBase, 'letterboxd-liked-films'),
    catalogoLetterboxd(fetchFn, lbBase, 'letterboxd-diary'),
    catalogoLetterboxd(fetchFn, lbBase, 'letterboxd-watchlist'),
  ]);
  log(`Letterboxd: ${curtidos.length} curtidos, ${diario.length} no diário, ${watchlist.length} na watchlist`);
  const vistos = new Set([...curtidos, ...diario].map((m) => m.id));
  if (trakt?.clientId && trakt?.usuario) {
    try {
      const doTrakt = await vistosNoTrakt(fetchFn, trakt.clientId, trakt.usuario);
      for (const id of doTrakt) vistos.add(id);
      log(`Trakt: ${doTrakt.size} filmes vistos (total combinado: ${vistos.size})`);
    } catch (e) { log(`Trakt indisponível, seguindo só com o Letterboxd: ${e.message}`); }
  }
  const naWatchlist = new Set(watchlist.map((m) => m.id));

  // Pontuação: filme curtido vale 2, filme no diário vale 1
  const pontos = new Map();
  const ref = new Map();
  for (const [lista, peso] of [[curtidos, 2], [diario, 1]]) {
    for (const m of lista) for (const d of m.director || []) {
      pontos.set(d, (pontos.get(d) || 0) + peso);
      if (/^tt\d+$/.test(m.id)) ref.set(d, [...(ref.get(d) || []), m.id]);
    }
  }
  const ordenado = [...pontos.entries()].sort((a, b) => b[1] - a[1]);
  const ranking = [
    ...diretoresFixos.filter((n) => pontos.has(n)).map((n) => [n, pontos.get(n)]),
    ...ordenado.filter(([n]) => !diretoresFixos.includes(n)),
  ];

  const diretores = [];
  for (const [nome, pts] of ranking) {
    if (diretores.length >= N_DIRETORES) break;
    if (!ref.has(nome)) continue;
    let filmes;
    try { filmes = await filmografia(fetchFn, nome, ref.get(nome)); } catch (e) { log(`  pulei ${nome}: ${e.message}`); continue; }
    const naoVistos = filmes.filter((f) => !vistos.has(f.id)).sort((a, b) => b.sl - a.sl);
    log(`  ${nome}: ${pts} pts, ${filmes.length} filmes, ${naoVistos.length} não vistos`);
    if (naoVistos.length < MIN_NAO_VISTOS) continue;
    diretores.push({ nome, pts, vistos: filmes.length - naoVistos.length, filmes: naoVistos.slice(0, ITENS_POR_FILEIRA) });
  }

  // Sessão da semana: watchlist + os 3 filmes mais conhecidos de cada diretor favorito
  const semana = semanaISO(agora);
  const recentes = new Set(historico.slice(-SEMANAS_SEM_REPETIR).map((h) => h.id));
  const candidatos = new Map();
  for (const m of watchlist) {
    const fav = (m.director || []).find((d) => diretores.some((x) => x.nome === d));
    candidatos.set(m.id, { id: m.id, nome: m.name, ano: m.year, peso: fav ? 3 : 2, motivo: fav ? `Está na sua watchlist e é de ${fav}, um dos seus diretores favoritos.` : 'Está na sua watchlist do Letterboxd.' });
  }
  for (const d of diretores) for (const f of d.filmes.slice(0, 3)) {
    if (!candidatos.has(f.id)) candidatos.set(f.id, { id: f.id, nome: f.nome, ano: f.ano, peso: 1, motivo: `Você já viu ${d.vistos} filmes de ${d.nome}. Este é um dos mais conhecidos que faltam.` });
  }
  let pool = [...candidatos.values()].filter((c) => !recentes.has(c.id) && !vistos.has(c.id));
  if (!pool.length) pool = [...candidatos.values()];
  pool.sort((a, b) => a.id.localeCompare(b.id));
  const sorteio = rng(semana);
  let alvo = sorteio() * pool.reduce((s, c) => s + c.peso, 0);
  let escolhido = pool[pool.length - 1];
  for (const c of pool) { alvo -= c.peso; if (alvo <= 0) { escolhido = c; break; } }
  const jaRegistrada = historico.find((h) => h.semana === semana);
  if (jaRegistrada) escolhido = candidatos.get(jaRegistrada.id) || { ...jaRegistrada, motivo: jaRegistrada.motivo || '' };
  log(`Sessão da semana ${semana}: ${escolhido.nome} (${escolhido.id})`);

  const novoHistorico = jaRegistrada ? historico : [...historico, { semana, id: escolhido.id, nome: escolhido.nome, motivo: escolhido.motivo }];

  // Saída: arquivos estáticos do addon
  const catalogos = [
    { type: 'movie', id: 'sessao-da-semana', name: 'Sessão da semana' },
    ...diretores.map((d) => ({ type: 'movie', id: `diretor-${slug(d.nome)}`, name: `Mais de ${d.nome}` })),
  ];
  const manifest = {
    id: 'br.lebaminoba.curadoria',
    version: '1.0.0',
    name: 'Curadoria do lebaminoba',
    description: 'Sessão da semana e mais filmes dos seus diretores favoritos, a partir do seu Letterboxd. Atualiza toda segunda-feira.',
    resources: ['catalog'],
    types: ['movie'],
    idPrefixes: ['tt'],
    catalogs: catalogos,
    behaviorHints: { configurable: false },
  };
  const arquivos = { 'manifest.json': manifest };
  arquivos['catalog/movie/sessao-da-semana.json'] = {
    metas: [{
      id: escolhido.id, type: 'movie', name: escolhido.nome, poster: poster(escolhido.id),
      releaseInfo: escolhido.ano ? String(escolhido.ano) : undefined,
      description: `🎬 Sessão da semana (${intervaloDaSemana(agora)}). ${escolhido.motivo}`,
    }],
  };
  for (const d of diretores) {
    arquivos[`catalog/movie/diretor-${slug(d.nome)}.json`] = {
      metas: d.filmes.map((f) => ({
        id: f.id, type: 'movie', name: f.nome, poster: poster(f.id),
        releaseInfo: f.ano ? String(f.ano) : undefined,
        description: `De ${d.nome}.${naWatchlist.has(f.id) ? ' Já está na sua watchlist.' : ''}`,
      })),
    };
  }
  const mudouDiretores = diretoresFixos.length > 0 && (diretoresFixos.length !== diretores.length || diretores.some((d) => !diretoresFixos.includes(d.nome)));
  return { arquivos, historico: novoHistorico, diretores: diretores.map((d) => d.nome), mudouDiretores, resumo: { semana, escolhido, diretores: diretores.map((d) => ({ nome: d.nome, pts: d.pts, qtd: d.filmes.length, top: d.filmes.slice(0, 5).map((f) => `${f.nome} (${f.ano})`) })) } };
}
