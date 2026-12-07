// Roda o gerador e grava os arquivos do addon em ./public
// Uso: LB_BASE="https://.../" node build.js
import { gerar } from './core.js';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

// Aceita o link do addon com ou sem "manifest.json" no final (e com stremio:// no lugar de https://)
const lbBase = (process.env.LB_BASE || '').trim().replace(/^stremio:\/\//, 'https://').replace(/manifest\.json$/, '');
if (!lbBase) { console.error('Defina o segredo LB_BASE com o link do seu addon do Letterboxd'); process.exit(1); }

const lerJson = async (p, padrao) => { try { return JSON.parse(await readFile(p, 'utf8')); } catch { return padrao; } };
const estado = await lerJson('state/estado.json', { historico: [], diretores: [] });

const r = await gerar({
  fetchFn: (url, opts) => fetch(url, opts),
  lbBase: lbBase.endsWith('/') ? lbBase : lbBase + '/',
  trakt: { clientId: (process.env.TRAKT_CLIENT_ID || '').trim(), usuario: (process.env.TRAKT_USER || '').trim() },
  historico: estado.historico,
  diretoresFixos: estado.diretores,
  log: console.log,
});

for (const [caminho, conteudo] of Object.entries(r.arquivos)) {
  const destino = join('public', caminho);
  await mkdir(dirname(destino), { recursive: true });
  await writeFile(destino, JSON.stringify(conteudo));
}
await writeFile('public/.nojekyll', '');
await mkdir('state', { recursive: true });
await writeFile('state/estado.json', JSON.stringify({ historico: r.historico, diretores: r.diretores }, null, 2) + '\n');

console.log('\nResumo:', JSON.stringify(r.resumo, null, 2));
if (r.mudouDiretores) console.log('\n⚠ A lista de diretores mudou. Reinstale o addon no Stremio para ver as novas fileiras.');
