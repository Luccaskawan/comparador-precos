import * as db from './db.js';
import { api, config, ErroAPI, urlLoginML } from './api.js';
import {
  interpretarFala, textoBusca, precoUnitario, brl, descricaoMedida, asinDoLink, normalizar,
} from './fala.js';

// ---------------------------------------------------------------- estado
const estado = {
  servidor: null, // {mercado_livre, ia, pin}
  rascunho: null, // item interpretado, ainda não salvo
  rascunhoIA: false,
  ouvindo: false,
  processando: false,
  histBusca: '',
  textoFala: '',
  voltarPara: '#registrar',
};

const LOJAS = {
  fisico: { nome: 'Mercado', ico: '🏪', classe: 'fisico' },
  ml: { nome: 'Mercado Livre', ico: '🤝', classe: 'ml' },
  amazon: { nome: 'Amazon', ico: '📦', classe: 'amazon' },
};

const $ = (sel, raiz = document) => raiz.querySelector(sel);
const conteudo = $('#conteudo');

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
const numCampo = (v) => {
  const n = parseFloat(String(v ?? '').replace(/\s/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : null;
};
const fmtPreco = (n) => (n === null || n === undefined ? '' : n.toFixed(2).replace('.', ','));
const fmtNum = (n) => (n === null || n === undefined ? '' : String(n).replace('.', ','));
const dataCurta = (iso) => new Date(iso).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit' });
const dataHora = (iso) => new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

let timerAviso;
function avisar(msg, ms = 2800) {
  const el = $('#aviso');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(timerAviso);
  timerAviso = setTimeout(() => { el.hidden = true; }, ms);
}

// ---------------------------------------------------------------- visita (uma ida ao mercado)
async function visitaAtual() {
  let id = '';
  try { id = localStorage.getItem('visitaAtual') || ''; } catch { /* */ }
  let v = id && await db.obter('visitas', id);
  if (!v || v.finalizadaEm) {
    v = { id: db.novoId(), criadaEm: new Date().toISOString(), finalizadaEm: null };
    await db.salvar('visitas', v);
    try { localStorage.setItem('visitaAtual', v.id); } catch { /* */ }
  }
  return v;
}

async function registrosDaVisita() {
  const v = await visitaAtual();
  return (await db.todos('registros')).filter((r) => r.visitaId === v.id)
    .sort((a, b) => b.criadoEm.localeCompare(a.criadoEm));
}

// ---------------------------------------------------------------- preços de cada loja
function ofertaML(reg) {
  const o = reg.ml?.ofertas?.find((x) => x.id === reg.ml.escolhida);
  return o || null;
}

function precosDoItem(reg) {
  const lojas = {};
  if (reg.preco) {
    lojas.fisico = { preco: reg.preco, unit: precoUnitario(reg.preco, reg.quantidade, reg.unidade, reg.embalagens) };
  }
  const o = ofertaML(reg);
  if (o) {
    // quantidade do anúncio: usa a detectada no título; senão assume o mesmo tamanho do item
    const unit = o.preco_unitario
      ? { valor: o.preco_unitario, rotulo: `R$/${o.unidade}`, base: o.unidade }
      : precoUnitario(o.preco, reg.quantidade, reg.unidade, reg.embalagens);
    lojas.ml = { preco: o.preco, unit, oferta: o };
  }
  const a = reg.amazon;
  if (a?.preco) {
    lojas.amazon = { preco: a.preco, unit: precoUnitario(a.preco, a.quantidade, a.unidade, a.embalagens) };
  }
  // melhor loja: por preço unitário quando todos têm a mesma base; senão por preço total
  const lista = Object.entries(lojas);
  const bases = new Set(lista.map(([, v]) => v.unit?.base));
  const porUnit = lista.length > 0 && lista.every(([, v]) => v.unit) && bases.size === 1;
  let melhor = null;
  if (lista.length > 1) {
    melhor = lista.reduce((m, atual) => {
      const val = (x) => (porUnit ? x[1].unit.valor : x[1].preco);
      return val(atual) < val(m) ? atual : m;
    })[0];
  }
  return { lojas, melhor, porUnit };
}

function precoNoCarrinho(reg) {
  const p = precosDoItem(reg).lojas[reg.carrinho];
  return p ? p.preco * (reg.qtd || 1) : 0;
}

// ---------------------------------------------------------------- comparação com o Mercado Livre
// Grava só o campo "ml" sobre a versão mais recente do item, para não desfazer
// o que o usuário mudou enquanto a busca rodava (carrinho, preço etc.).
async function gravarML(id, mudancas) {
  const atual = await db.obter('registros', id);
  if (!atual) return null; // item excluído durante a busca
  atual.ml = { ...(atual.ml || {}), ...mudancas };
  await db.salvar('registros', atual);
  atualizarSeAberto(id);
  return atual;
}

async function compararML(reg, { forcar = false } = {}) {
  const ml = reg.ml || { status: 'pendente', ofertas: [], escolhida: null };
  if (!navigator.onLine) return gravarML(reg.id, { status: 'sem-conexao' });
  if (estado.servidor && !estado.servidor.mercado_livre) return gravarML(reg.id, { status: 'indisponivel' });
  if (!config.sessaoML) return gravarML(reg.id, { status: 'desconectado' });
  if (ml.status === 'ok' && !forcar) return reg;

  await gravarML(reg.id, { status: 'buscando', inicio: Date.now(), consulta: ml.consulta });
  const consulta = ml.consulta || reg.busca || textoBusca(reg);
  try {
    const r = await api.buscarML({
      q: consulta,
      produto: [reg.produto, reg.marca].filter(Boolean).join(' '),
      quantidade: reg.quantidade,
      unidade: reg.unidade,
      embalagens: reg.embalagens || 1,
    });
    const escolhida = r.ofertas.some((o) => o.id === ml.escolhida) ? ml.escolhida : null;
    return gravarML(reg.id, {
      ofertas: r.ofertas, fonte: r.fonte, status: r.ofertas.length ? 'ok' : 'vazio',
      buscadoEm: new Date().toISOString(), escolhida, mensagem: null,
    });
  } catch (e) {
    if (e instanceof ErroAPI && e.status === 0) return gravarML(reg.id, { status: 'sem-conexao' });
    if (e instanceof ErroAPI && e.status === 401 && !/PIN/i.test(e.message)) {
      config.sessaoML = '';
      return gravarML(reg.id, { status: 'desconectado' });
    }
    return gravarML(reg.id, { status: 'erro', mensagem: e.message });
  }
}

// Compara em segundo plano tudo o que ficou pendente (sinal fraco, sem login etc.)
async function processarPendentes() {
  if (estado.processando || !navigator.onLine) return;
  estado.processando = true;
  try {
    const agora = Date.now();
    const pend = (await db.todos('registros')).filter((r) => ['pendente', 'sem-conexao'].includes(r.ml?.status)
      || (r.ml?.status === 'buscando' && agora - (r.ml.inicio || 0) > 60000) // busca interrompida
      || (r.ml?.status === 'desconectado' && config.sessaoML));
    for (const r of pend) {
      // eslint-disable-next-line no-await-in-loop
      await compararML(r, { forcar: true });
    }
  } finally { estado.processando = false; }
}

function atualizarSeAberto(id) {
  if (location.hash === `#item/${id}`) render();
}

// ---------------------------------------------------------------- voz
const Reconhecimento = window.SpeechRecognition || window.webkitSpeechRecognition;
let reconhecedor = null;

function ouvir() {
  const caixa = $('#fala');
  if (!Reconhecimento) {
    caixa?.focus();
    avisar('Toque no 🎤 do teclado do iPhone para ditar.');
    return;
  }
  if (estado.ouvindo) { reconhecedor?.stop(); return; }
  reconhecedor = new Reconhecimento();
  reconhecedor.lang = 'pt-BR';
  reconhecedor.interimResults = true;
  reconhecedor.continuous = false;
  let final = '';
  reconhecedor.onresult = (ev) => {
    let parcial = '';
    for (let i = ev.resultIndex; i < ev.results.length; i++) {
      const t = ev.results[i][0].transcript;
      if (ev.results[i].isFinal) final += t; else parcial += t;
    }
    if (caixa) caixa.value = (final + ' ' + parcial).trim();
  };
  reconhecedor.onerror = (ev) => {
    if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
      avisar('Microfone bloqueado. Use o 🎤 do teclado ou libere em Ajustes do iPhone > Safari.', 5000);
    } else if (ev.error !== 'no-speech' && ev.error !== 'aborted') avisar(`Erro no reconhecimento: ${ev.error}`);
  };
  reconhecedor.onend = () => {
    estado.ouvindo = false;
    $('#mic')?.classList.remove('ouvindo');
    const texto = (caixa?.value || final).trim();
    if (texto) interpretar(texto);
  };
  try {
    reconhecedor.start();
    estado.ouvindo = true;
    $('#mic')?.classList.add('ouvindo');
  } catch {
    caixa?.focus();
    avisar('Não consegui usar o microfone. Use o 🎤 do teclado.');
  }
}

async function interpretar(texto) {
  estado.textoFala = texto;
  const local = interpretarFala(texto);
  estado.rascunho = local;
  estado.rascunhoIA = false;
  render();
  if (estado.servidor?.ia && navigator.onLine) {
    try {
      const ia = await api.interpretar(texto);
      if (estado.rascunho?.texto !== local.texto || estado.rascunho.editado) return;
      const unidade = ['kg', 'g', 'L', 'ml', 'un'].find((u) => u.toLowerCase() === String(ia.unidade || '').toLowerCase()) || null;
      estado.rascunho = {
        ...local,
        produto: ia.produto || local.produto,
        marca: ia.marca || null,
        quantidade: ia.quantidade ?? local.quantidade,
        unidade: unidade || local.unidade,
        embalagens: ia.embalagens || local.embalagens || 1,
        preco: ia.preco ?? local.preco,
        busca: ia.busca || local.busca,
      };
      estado.rascunhoIA = true;
      if (location.hash === '' || location.hash === '#registrar') render();
    } catch { /* fica com a interpretação local */ }
  }
}

function lerFormularioRascunho() {
  const f = $('#form-rascunho');
  if (!f) return estado.rascunho;
  const d = new FormData(f);
  const r = {
    ...estado.rascunho,
    produto: String(d.get('produto') || '').trim(),
    marca: String(d.get('marca') || '').trim() || null,
    quantidade: numCampo(d.get('quantidade')),
    unidade: d.get('unidade') || null,
    embalagens: Math.max(1, parseInt(d.get('embalagens'), 10) || 1),
    preco: numCampo(d.get('preco')),
  };
  r.busca = textoBusca(r);
  return r;
}

async function salvarRascunho() {
  const r = lerFormularioRascunho();
  if (!r.produto) { avisar('Diga ou digite o nome do produto.'); return; }
  if (!r.preco) { avisar('Informe o preço da prateleira.'); $('#form-rascunho [name=preco]')?.focus(); return; }
  const v = await visitaAtual();
  const reg = {
    id: db.novoId(),
    visitaId: v.id,
    criadoEm: new Date().toISOString(),
    texto: r.texto || '',
    produto: r.produto,
    marca: r.marca,
    quantidade: r.quantidade,
    unidade: r.quantidade ? r.unidade : (r.embalagens > 1 ? 'un' : null),
    embalagens: r.embalagens,
    preco: r.preco,
    busca: r.busca,
    ml: { status: 'pendente', ofertas: [], escolhida: null },
    amazon: null,
    carrinho: null,
    qtd: 1,
  };
  await db.salvar('registros', reg);
  estado.rascunho = null;
  estado.textoFala = '';
  estado.voltarPara = '#registrar';
  location.hash = `#item/${reg.id}`;
  compararML(reg);
}

// ---------------------------------------------------------------- telas
function telaRegistrar(itens) {
  const r = estado.rascunho;
  const instalar = !navigator.standalone && !matchMedia('(display-mode: standalone)').matches
    ? `<div class="cartao instalar">📲 <b>Instale no iPhone:</b> toque em <b>Compartilhar</b> (□↑) e depois em <b>Adicionar à Tela de Início</b>.</div>` : '';
  const dicaVoz = Reconhecimento
    ? 'Toque e diga, por exemplo: <b>“arroz Camil 5 quilos 25,90”</b>'
    : 'Toque na caixa abaixo e use o <b>🎤 do teclado</b>. Ex.: “arroz Camil 5 quilos 25,90”';

  let form = '';
  if (r) {
    const unit = precoUnitario(r.preco, r.quantidade, r.unidade, r.embalagens);
    const opc = (u, rot) => `<option value="${u}" ${r.unidade === u ? 'selected' : ''}>${rot}</option>`;
    form = `
      <form class="cartao" id="form-rascunho" autocomplete="off">
        <div class="carrinho-titulo"><h2>Confirme o item</h2>${estado.rascunhoIA ? '<span class="ia-tag">✨ ajustado pela IA</span>' : ''}</div>
        <label for="f-produto">Produto</label>
        <input id="f-produto" name="produto" value="${esc(r.produto)}" required>
        <label for="f-marca">Marca (opcional)</label>
        <input id="f-marca" name="marca" value="${esc(r.marca || '')}">
        <div class="grade-3">
          <div><label for="f-qtd">Tamanho</label><input id="f-qtd" name="quantidade" inputmode="decimal" value="${esc(fmtNum(r.quantidade))}" placeholder="5"></div>
          <div><label for="f-un">Unidade</label><select id="f-un" name="unidade">
            <option value="">—</option>${opc('kg', 'kg')}${opc('g', 'g')}${opc('L', 'L')}${opc('ml', 'ml')}${opc('un', 'un')}</select></div>
          <div><label for="f-emb">Kit c/</label><input id="f-emb" name="embalagens" inputmode="numeric" value="${esc(r.embalagens || 1)}"></div>
        </div>
        <label for="f-preco">Preço na prateleira (R$)</label>
        <input id="f-preco" name="preco" inputmode="decimal" value="${esc(fmtPreco(r.preco))}" placeholder="0,00" required>
        <div class="previa-unit" id="previa-unit">${unit ? `Preço unitário: <b>${brl(unit.valor)}</b> ${unit.rotulo}` : 'Informe tamanho e unidade para comparar pelo preço unitário.'}</div>
        <button type="submit" class="btn">Salvar e comparar</button>
        <button type="button" class="btn fantasma" data-acao="descartar">Descartar</button>
      </form>`;
  }

  const lista = itens.length ? itens.slice(0, 8).map(itemLista).join('') : '<div class="vazio">Nenhum item registrado nesta compra ainda.</div>';
  return `
    ${instalar}
    <div class="mic-area">
      <button class="mic ${estado.ouvindo ? 'ouvindo' : ''}" id="mic" data-acao="ouvir" aria-label="Falar o produto e o preço">🎤</button>
      <div class="mic-dica">${dicaVoz}</div>
    </div>
    <div class="cartao">
      <label for="fala">O que você disse</label>
      <textarea id="fala" rows="2" placeholder="arroz camil 5 quilos 25,90" enterkeyhint="done">${esc(estado.textoFala)}</textarea>
      <button class="btn sec" data-acao="interpretar">Interpretar</button>
    </div>
    ${form}
    <h2>Itens desta compra (${itens.length})</h2>
    <div class="cartao">${lista}</div>`;
}

function seloStatusML(reg) {
  const s = reg.ml?.status;
  const mapa = {
    pendente: ['⏳ ML pendente', ''], buscando: ['🔎 buscando no ML', ''], 'sem-conexao': ['📶 ML na fila', 'alerta'],
    desconectado: ['🔌 conectar ML', 'alerta'], erro: ['⚠️ erro no ML', 'alerta'], vazio: ['ML sem resultado', ''],
    indisponivel: ['', ''],
  };
  if (s === 'ok') return reg.ml.escolhida ? '' : '<span class="chip">👆 escolher no ML</span>';
  const [txt, cls] = mapa[s] || ['', ''];
  return txt ? `<span class="chip ${cls}">${txt}</span>` : '';
}

function itemLista(reg) {
  const { lojas, melhor } = precosDoItem(reg);
  const unit = lojas.fisico?.unit;
  const carrinho = reg.carrinho ? `<span class="chip ${LOJAS[reg.carrinho].classe}">${LOJAS[reg.carrinho].ico} ${LOJAS[reg.carrinho].nome}</span>` : '';
  const melhorChip = melhor && !reg.carrinho ? `<span class="chip bom">mais barato: ${LOJAS[melhor].nome}</span>` : '';
  return `
    <a class="item-lista" href="#item/${reg.id}">
      <div class="item-info">
        <div class="item-nome">${esc(reg.produto)}${reg.marca ? ` · ${esc(reg.marca)}` : ''}</div>
        <div class="item-detalhe">${esc(descricaoMedida(reg))} ${carrinho} ${melhorChip} ${seloStatusML(reg)}</div>
      </div>
      <div class="item-preco">${brl(reg.preco)}${unit ? `<small>${brl(unit.valor)} ${unit.rotulo}</small>` : ''}</div>
    </a>`;
}

function blocoOfertasML(reg) {
  const ml = reg.ml || {};
  const consulta = ml.consulta || reg.busca || '';
  const busca = `
    <form class="btns-lado" id="form-busca-ml" style="margin-top:10px">
      <input name="consulta" value="${esc(consulta)}" aria-label="Termo de busca no Mercado Livre">
      <button class="btn sec pequeno" style="margin-top:0">Buscar</button>
    </form>`;
  const estados = {
    pendente: '<div class="estado"><span class="giro"></span> Aguardando para buscar…</div>',
    buscando: '<div class="estado"><span class="giro"></span> Buscando no Mercado Livre…</div>',
    'sem-conexao': '<div class="estado">📶 Sem internet. A busca acontece sozinha quando o sinal voltar.</div>',
    desconectado: '<div class="estado">🔌 Conecte sua conta do Mercado Livre em <a href="#ajustes">Ajustes</a>.</div>',
    indisponivel: '<div class="estado">O Mercado Livre não está configurado no servidor.</div>',
    vazio: '<div class="estado">Nenhum anúncio encontrado. Tente outro termo.</div>',
    erro: `<div class="estado">⚠️ ${esc(ml.mensagem || 'Erro ao buscar')}</div>`,
  };
  if (ml.status !== 'ok') return (estados[ml.status] || '') + busca;

  const ofertas = ml.ofertas.map((o, i) => {
    const unit = o.preco_unitario ? `${brl(o.preco_unitario)} R$/${o.unidade}` : '';
    const selos = [
      o.full ? '<span class="chip ml">⚡ Full</span>' : '',
      o.frete_gratis ? '<span class="chip bom">Frete grátis</span>' : '',
      o.embalagens > 1 ? `<span class="chip">kit ${o.embalagens}</span>` : '',
      i === 0 && !ml.escolhida ? '<span class="chip">sugerido</span>' : '',
    ].join('');
    return `
      <div class="oferta ${ml.escolhida === o.id ? 'escolhida' : ''}" role="button" tabindex="0" data-acao="escolher-ml" data-id="${esc(o.id)}">
        ${o.imagem ? `<img src="${esc(o.imagem)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '<div class="sem-img">🛍️</div>'}
        <div>
          <div class="oferta-titulo">${esc(o.titulo)}</div>
          <div class="oferta-precos">
            <span class="oferta-preco">${brl(o.preco)}</span>
            ${o.preco_original ? `<span class="oferta-de">${brl(o.preco_original)}</span>` : ''}
            ${unit ? `<span class="oferta-unit">${unit}</span>` : ''}
          </div>
          <div class="oferta-selos">${selos}<a class="oferta-link" href="${esc(o.link)}" target="_blank" rel="noopener" data-acao="link">Ver ↗</a></div>
        </div>
      </div>`;
  }).join('');
  return `
    <p class="sub">Toque no anúncio equivalente. ${ml.buscadoEm ? `Buscado ${dataHora(ml.buscadoEm)}.` : ''}</p>
    <div class="ofertas">${ofertas}</div>${busca}`;
}

function blocoAmazon(reg) {
  const a = reg.amazon || {};
  const urlBusca = `https://www.amazon.com.br/s?k=${encodeURIComponent(reg.busca || reg.produto)}`;
  const opc = (u) => `<option value="${u}" ${(a.unidade ?? reg.unidade) === u ? 'selected' : ''}>${u}</option>`;
  return `
    <a class="btn amazon" href="${urlBusca}" target="_blank" rel="noopener">Abrir busca na Amazon ↗</a>
    <p class="sub" style="margin-top:8px">Veja o preço no app/site da Amazon (com seu Prime e CEP) e anote aqui.</p>
    <form id="form-amazon" autocomplete="off">
      <div class="grade">
        <div><label for="a-preco">Preço na Amazon (R$)</label><input id="a-preco" name="preco" inputmode="decimal" value="${esc(fmtPreco(a.preco))}" placeholder="0,00"></div>
        <div><label for="a-emb">Kit c/</label><input id="a-emb" name="embalagens" inputmode="numeric" value="${esc(a.embalagens ?? reg.embalagens ?? 1)}"></div>
      </div>
      <div class="grade">
        <div><label for="a-qtd">Tamanho</label><input id="a-qtd" name="quantidade" inputmode="decimal" value="${esc(fmtNum(a.quantidade ?? reg.quantidade))}"></div>
        <div><label for="a-un">Unidade</label><select id="a-un" name="unidade"><option value="">—</option>${opc('kg')}${opc('g')}${opc('L')}${opc('ml')}${opc('un')}</select></div>
      </div>
      <label for="a-link">Link do produto (opcional, para o carrinho)</label>
      <input id="a-link" name="link" type="url" inputmode="url" value="${esc(a.link || '')}" placeholder="Compartilhar → Copiar link">
      ${a.asin ? `<div class="sub" style="margin-top:6px">ASIN: <code>${esc(a.asin)}</code></div>` : ''}
      <label class="linha-check"><input type="checkbox" name="prime" ${a.prime ? 'checked' : ''}> Entrega Prime / frete grátis</label>
      <button class="btn sec">Salvar preço da Amazon</button>
    </form>`;
}

function blocoComparacao(reg) {
  const { lojas, melhor, porUnit } = precosDoItem(reg);
  const linhas = ['fisico', 'ml', 'amazon'].map((k) => {
    const p = lojas[k];
    const loja = LOJAS[k];
    if (!p) return `<div class="comp-linha"><span>${loja.ico}</span><span class="comp-loja">${loja.nome}</span><span class="comp-valor"><small>—</small></span></div>`;
    const extra = k === 'ml' && p.oferta ? [p.oferta.full ? 'Full' : '', p.oferta.frete_gratis ? 'frete grátis' : ''].filter(Boolean).join(' · ')
      : k === 'amazon' && reg.amazon?.prime ? 'Prime' : '';
    return `
      <div class="comp-linha ${melhor === k ? 'melhor' : ''}">
        <span>${loja.ico}</span>
        <span><span class="comp-loja">${loja.nome}</span>${melhor === k ? ' <span class="chip bom">mais barato</span>' : ''}${extra ? `<div class="comp-nota">${extra}</div>` : ''}</span>
        <span class="comp-valor">${brl(p.preco)}${p.unit ? `<small>${brl(p.unit.valor)} ${p.unit.rotulo}</small>` : ''}</span>
      </div>`;
  }).join('');
  const nota = Object.keys(lojas).length > 1 && !porUnit
    ? '<p class="sub" style="margin-top:8px">⚠️ Tamanhos sem unidade comparável: comparando pelo preço total.</p>' : '';
  return `<div class="comparacao">${linhas}</div>${nota}`;
}

async function telaItem(id) {
  const reg = await db.obter('registros', id);
  if (!reg) return '<a class="voltar" href="#registrar">‹ Voltar</a><div class="cartao">Item não encontrado.</div>';
  const { melhor } = precosDoItem(reg);
  const botoes = Object.entries(LOJAS).map(([k, l]) => `
    <button data-acao="carrinho" data-loja="${k}" class="${reg.carrinho === k ? 'ativo' : ''} ${!reg.carrinho && melhor === k ? 'sugerido' : ''}">
      <span class="ico">${l.ico}</span>${l.nome}</button>`).join('');
  const voltar = estado.voltarPara || '#registrar';
  return `
    <a class="voltar" href="${voltar}">‹ Voltar</a>
    <div class="item-cabecalho">
      <h1>${esc(reg.produto)}</h1>
      <div class="sub">${[reg.marca, descricaoMedida(reg), dataHora(reg.criadoEm)].filter(Boolean).map(esc).join(' · ')}</div>
    </div>
    <div class="cartao">${blocoComparacao(reg)}
      <h2>Mandar para o carrinho</h2>
      <div class="carrinho-botoes">${botoes}</div>
    </div>
    <h2>🤝 Mercado Livre</h2>
    <div class="cartao">${blocoOfertasML(reg)}</div>
    <h2>📦 Amazon</h2>
    <div class="cartao">${blocoAmazon(reg)}</div>
    <h2>🏪 Mercado físico</h2>
    <form class="cartao" id="form-fisico">
      <div class="grade">
        <div><label for="p-preco">Preço (R$)</label><input id="p-preco" name="preco" inputmode="decimal" value="${esc(fmtPreco(reg.preco))}"></div>
        <div><label for="p-emb">Kit c/</label><input id="p-emb" name="embalagens" inputmode="numeric" value="${esc(reg.embalagens || 1)}"></div>
      </div>
      <div class="grade">
        <div><label for="p-qtd">Tamanho</label><input id="p-qtd" name="quantidade" inputmode="decimal" value="${esc(fmtNum(reg.quantidade))}"></div>
        <div><label for="p-un">Unidade</label><select id="p-un" name="unidade"><option value="">—</option>${['kg', 'g', 'L', 'ml', 'un'].map((u) => `<option ${reg.unidade === u ? 'selected' : ''}>${u}</option>`).join('')}</select></div>
      </div>
      <button class="btn sec">Salvar alterações</button>
    </form>
    <button class="btn perigo" data-acao="excluir">Excluir item</button>`;
}

function grupoCarrinho(chave, itens) {
  const loja = LOJAS[chave];
  const total = itens.reduce((s, r) => s + precoNoCarrinho(r), 0);
  const linhas = itens.length ? itens.map((r) => {
    const p = precosDoItem(r).lojas[chave];
    return `
      <div class="item-lista">
        <a class="item-info" href="#item/${r.id}" style="color:inherit;text-decoration:none">
          <div class="item-nome">${esc(r.produto)}</div>
          <div class="item-detalhe">${esc(descricaoMedida(r))} · ${p ? brl(p.preco) : 'sem preço'} cada</div>
        </a>
        <div class="qtd" aria-label="Quantidade">
          <button data-acao="qtd" data-id="${r.id}" data-delta="-1" aria-label="Menos">−</button>
          <span>${r.qtd || 1}</span>
          <button data-acao="qtd" data-id="${r.id}" data-delta="1" aria-label="Mais">+</button>
        </div>
      </div>`;
  }).join('') : '<div class="vazio">Vazio.</div>';
  return `
    <div class="cartao">
      <div class="carrinho-titulo"><h2>${loja.ico} ${loja.nome}</h2><span class="total">${brl(total)}</span></div>
      <div style="margin-top:10px">${linhas}</div>
    </div>`;
}

async function telaCarrinhos() {
  const itens = await registrosDaVisita();
  const por = (k) => itens.filter((r) => r.carrinho === k);
  const semCarrinho = itens.filter((r) => !r.carrinho);
  const total = itens.filter((r) => r.carrinho).reduce((s, r) => s + precoNoCarrinho(r), 0);
  return `
    <div class="resumo-total"><span>Total geral estimado</span><span class="total">${brl(total)}</span></div>
    ${grupoCarrinho('fisico', por('fisico'))}
    ${grupoCarrinho('ml', por('ml'))}
    ${grupoCarrinho('amazon', por('amazon'))}
    ${semCarrinho.length ? `<h2>Sem carrinho (${semCarrinho.length})</h2><div class="cartao">${semCarrinho.map(itemLista).join('')}</div>` : ''}
    <a class="btn" href="#fechamento">Fechamento da compra</a>`;
}

async function telaFechamento() {
  const itens = (await registrosDaVisita()).filter((r) => r.carrinho);
  const fis = itens.filter((r) => r.carrinho === 'fisico');
  const ml = itens.filter((r) => r.carrinho === 'ml');
  const amz = itens.filter((r) => r.carrinho === 'amazon');
  const soma = (l) => l.reduce((s, r) => s + precoNoCarrinho(r), 0);

  const comAsin = amz.filter((r) => r.amazon?.asin);
  const semAsin = amz.filter((r) => !r.amazon?.asin);
  const linkCarrinho = comAsin.length ? `https://www.amazon.com.br/gp/aws/cart/add.html?${comAsin.map((r, i) =>
    `ASIN.${i + 1}=${encodeURIComponent(r.amazon.asin)}&Quantity.${i + 1}=${r.qtd || 1}`).join('&')}` : '';

  const linhaSimples = (r) => `<li>${esc(r.produto)} ${r.qtd > 1 ? `× ${r.qtd}` : ''} — ${brl(precoNoCarrinho(r))}</li>`;
  return `
    <a class="voltar" href="#carrinhos">‹ Carrinhos</a>
    <div class="cartao">
      <div class="carrinho-titulo"><h2>🏪 Pagar no caixa</h2><span class="total">${brl(soma(fis))}</span></div>
      ${fis.length ? `<ul class="lista-simples" style="margin-top:8px">${fis.map(linhaSimples).join('')}</ul>` : '<div class="vazio">Nada no carrinho do mercado.</div>'}
    </div>
    <div class="cartao">
      <div class="carrinho-titulo"><h2>📦 Amazon</h2><span class="total">${brl(soma(amz))}</span></div>
      ${amz.length ? `<ul class="lista-simples" style="margin-top:8px">${amz.map(linhaSimples).join('')}</ul>` : '<div class="vazio">Nada no carrinho da Amazon.</div>'}
      ${linkCarrinho ? `<a class="btn amazon" href="${esc(linkCarrinho)}" target="_blank" rel="noopener">Adicionar ${comAsin.length} ${comAsin.length > 1 ? 'itens' : 'item'} ao carrinho da Amazon ↗</a>` : ''}
      ${semAsin.map((r) => `<a class="btn fantasma pequeno" style="width:100%" href="${esc(r.amazon?.link || `https://www.amazon.com.br/s?k=${encodeURIComponent(r.busca || r.produto)}`)}" target="_blank" rel="noopener">${esc(r.produto)} ↗</a>`).join('')}
      ${semAsin.length ? '<p class="sub" style="margin-top:8px">Itens sem link de produto abrem a busca. Cole o link no item para entrar no carrinho automático.</p>' : ''}
    </div>
    <div class="cartao">
      <div class="carrinho-titulo"><h2>🤝 Mercado Livre</h2><span class="total">${brl(soma(ml))}</span></div>
      ${ml.length ? ml.map((r) => {
    const o = ofertaML(r);
    return `<a class="btn ml pequeno" style="width:100%" href="${esc(o?.link || `https://lista.mercadolivre.com.br/${encodeURIComponent(r.busca || r.produto)}`)}" target="_blank" rel="noopener">
          ${esc(r.produto)}${r.qtd > 1 ? ` × ${r.qtd}` : ''} — ${brl(precoNoCarrinho(r))} ↗</a>`;
  }).join('') : '<div class="vazio">Nada no carrinho do Mercado Livre.</div>'}
      ${ml.length ? '<p class="sub" style="margin-top:8px">O Mercado Livre não permite montar carrinho por link: abra cada anúncio e adicione.</p>' : ''}
    </div>
    <p class="sub">Preços online são o valor base do anúncio. Descontos de Prime, Meli+, cupons, Pix e frete aparecem ao abrir cada link.</p>
    <button class="btn" data-acao="concluir">Concluir esta compra</button>`;
}

function sparkline(valores) {
  if (valores.length < 2) return '';
  const min = Math.min(...valores); const max = Math.max(...valores);
  const w = 84; const h = 30; const p = 3;
  const pts = valores.map((v, i) => {
    const x = p + (i * (w - 2 * p)) / (valores.length - 1);
    const y = max === min ? h / 2 : h - p - ((v - min) * (h - 2 * p)) / (max - min);
    return [x.toFixed(1), y.toFixed(1)];
  });
  const [lx, ly] = pts.at(-1);
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" aria-hidden="true"><polyline points="${pts.map((q) => q.join(',')).join(' ')}"/><circle cx="${lx}" cy="${ly}" r="2.5"/></svg>`;
}

async function telaHistorico() {
  const todos = (await db.todos('registros')).sort((a, b) => a.criadoEm.localeCompare(b.criadoEm));
  const termo = normalizar(estado.histBusca);
  const grupos = new Map();
  for (const r of todos) {
    const chave = `${normalizar(r.produto)}|${normalizar(r.marca || '')}`;
    if (termo && !chave.includes(termo)) continue;
    if (!grupos.has(chave)) grupos.set(chave, []);
    grupos.get(chave).push(r);
  }
  const cards = [...grupos.values()].sort((a, b) => b.at(-1).criadoEm.localeCompare(a.at(-1).criadoEm)).map((regs) => {
    const ult = regs.at(-1);
    const valores = regs.map((r) => precoUnitario(r.preco, r.quantidade, r.unidade, r.embalagens)?.valor ?? r.preco);
    const rotulo = precoUnitario(ult.preco, ult.quantidade, ult.unidade, ult.embalagens)?.rotulo || '';
    const min = Math.min(...valores); const max = Math.max(...valores);
    let variacao = '';
    if (valores.length > 1) {
      const ant = valores.at(-2); const atual = valores.at(-1);
      const pct = ((atual - ant) / ant) * 100;
      if (Math.abs(pct) >= 0.5) variacao = `<span class="${pct > 0 ? 'variacao-sobe' : 'variacao-desce'}">${pct > 0 ? '▲' : '▼'} ${Math.abs(pct).toFixed(0)}%</span>`;
    }
    const entradas = regs.slice().reverse().map((r) => {
      const { lojas } = precosDoItem(r);
      const chips = Object.entries(lojas).map(([k, p]) => `<span class="chip ${LOJAS[k].classe}">${LOJAS[k].ico} ${brl(p.preco)}${p.unit ? ` · ${brl(p.unit.valor)}${p.unit.rotulo.replace('R$', '')}` : ''}</span>`).join('');
      return `<div class="hist-entrada">
        <span>${dataCurta(r.criadoEm)} · ${esc(descricaoMedida(r))}</span>
        <a href="#item/${r.id}" data-voltar="#historico" class="oferta-link" style="margin:0">abrir</a>
        <div class="hist-lojas">${chips}</div>
      </div>`;
    }).join('');
    return `
      <details class="cartao hist-grupo">
        <summary class="hist-cab">
          <div class="item-info">
            <div class="item-nome">${esc(ult.produto)}${ult.marca ? ` · ${esc(ult.marca)}` : ''}</div>
            <div class="hist-faixa">${regs.length} registro${regs.length > 1 ? 's' : ''} · mín ${brl(min)} · máx ${brl(max)} ${rotulo}</div>
          </div>
          ${sparkline(valores)}
          <div class="item-preco">${brl(ult.preco)}<small>${variacao}</small></div>
        </summary>
        <div class="hist-entradas">${entradas}</div>
      </details>`;
  }).join('');
  return `
    <input type="search" id="hist-busca" placeholder="Buscar produto…" value="${esc(estado.histBusca)}" aria-label="Buscar no histórico" style="margin-bottom:12px">
    ${cards || `<div class="cartao vazio">${todos.length ? 'Nada encontrado.' : 'Os preços que você registrar aparecem aqui.'}</div>`}`;
}

async function telaAjustes() {
  const s = estado.servidor;
  const st = (ok, sim, nao) => (ok ? `<span class="ok">${sim}</span>` : `<span class="nao">${nao}</span>`);
  const servidor = s
    ? `<ul class="lista-simples">
        <li>Servidor: ${st(true, 'online', '')}</li>
        <li>Mercado Livre no servidor: ${st(s.mercado_livre, 'configurado', 'não configurado')}</li>
        <li>IA para entender a fala: ${st(s.ia, 'ativa', 'desligada (usa regras locais)')}</li>
      </ul>`
    : `<p class="sub">${navigator.onLine ? 'Não foi possível falar com o servidor. Verifique o PIN.' : 'Sem internet agora.'}</p>`;
  const conectado = !!config.sessaoML;
  const total = (await db.todos('registros')).length;
  return `
    <h2>Servidor</h2>
    <div class="cartao">${servidor}
      <form id="form-pin" autocomplete="off">
        <label for="pin">PIN do app ${s?.pin ? '(exigido pelo servidor)' : '(se configurado)'}</label>
        <input id="pin" name="pin" type="password" inputmode="numeric" value="${esc(config.pin)}">
        <button class="btn sec">Salvar PIN</button>
      </form>
    </div>
    <h2>Mercado Livre</h2>
    <div class="cartao">
      <p class="sub">Status: ${st(conectado, 'conta conectada', 'não conectado')}</p>
      ${conectado
    ? '<button class="btn perigo" data-acao="desconectar-ml">Desconectar</button>'
    : `<button class="btn ml" data-acao="conectar-ml" ${s?.mercado_livre ? '' : 'disabled'}>Conectar minha conta</button>
           <p class="sub" style="margin-top:8px">Abre o login do Mercado Livre. Depois de autorizar, volte para este app.</p>`}
    </div>
    <h2>Dados</h2>
    <div class="cartao">
      <p class="sub">${total} registro${total === 1 ? '' : 's'} guardado${total === 1 ? '' : 's'} neste iPhone.</p>
      <button class="btn sec" data-acao="exportar">Exportar backup</button>
      <label class="btn fantasma" style="margin-top:12px">Importar backup<input type="file" id="importar" accept="application/json,.json" hidden></label>
    </div>
    <p class="sub" style="text-align:center">Comparador de Preços · dados ficam só neste aparelho</p>`;
}

// ---------------------------------------------------------------- roteamento
const TITULOS = { registrar: 'Registrar', item: 'Item', carrinhos: 'Carrinhos', fechamento: 'Fechamento', historico: 'Histórico', ajustes: 'Ajustes' };

async function render() {
  const [rota, param] = (location.hash.slice(1) || 'registrar').split('/');
  const aba = rota === 'item' ? (estado.voltarPara || '#registrar').slice(1) : rota === 'fechamento' ? 'carrinhos' : rota;
  document.querySelectorAll('.abas a').forEach((a) => a.classList.toggle('ativa', a.dataset.aba === aba));
  $('#titulo').textContent = TITULOS[rota] || 'Registrar';

  const focado = document.activeElement?.id;
  let html;
  if (rota === 'item') html = await telaItem(param);
  else if (rota === 'carrinhos') html = await telaCarrinhos();
  else if (rota === 'fechamento') html = await telaFechamento();
  else if (rota === 'historico') html = await telaHistorico();
  else if (rota === 'ajustes') html = await telaAjustes();
  else html = telaRegistrar(await registrosDaVisita());
  conteudo.innerHTML = html;
  if (focado === 'hist-busca') { const el = $('#hist-busca'); el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
  atualizarSelo();
}

async function atualizarSelo() {
  const n = (await registrosDaVisita()).filter((r) => r.carrinho).length;
  const selo = $('#selo-carrinhos');
  selo.hidden = !n;
  selo.textContent = n;
}

// ---------------------------------------------------------------- ações
async function regAtual() {
  const [rota, id] = location.hash.slice(1).split('/');
  return rota === 'item' ? db.obter('registros', id) : null;
}

conteudo.addEventListener('click', async (ev) => {
  const link = ev.target.closest('a[href^="#item/"]');
  if (link) estado.voltarPara = link.dataset.voltar || (location.hash.startsWith('#item') ? estado.voltarPara : location.hash || '#registrar');
  const alvo = ev.target.closest('[data-acao]');
  if (!alvo) return;
  const acao = alvo.dataset.acao;
  if (acao === 'link') return; // deixa abrir o anúncio sem escolher
  if (acao === 'ouvir') { ouvir(); return; }
  if (acao === 'interpretar') {
    const t = $('#fala').value.trim();
    if (t) interpretar(t); else avisar('Fale ou digite o produto e o preço.');
    return;
  }
  if (acao === 'descartar') { estado.rascunho = null; render(); return; }
  if (acao === 'qtd') {
    const r = await db.obter('registros', alvo.dataset.id);
    r.qtd = (r.qtd || 1) + Number(alvo.dataset.delta);
    if (r.qtd < 1) { r.qtd = 1; r.carrinho = null; avisar('Item tirado do carrinho.'); }
    await db.salvar('registros', r); render(); return;
  }
  if (acao === 'concluir') {
    if (!window.confirm('Concluir esta compra? Os itens continuam no histórico.')) return;
    const v = await visitaAtual();
    v.finalizadaEm = new Date().toISOString();
    await db.salvar('visitas', v);
    avisar('Compra concluída! ✅');
    location.hash = '#registrar';
    return;
  }
  if (acao === 'conectar-ml') { conectarML(); return; }
  if (acao === 'desconectar-ml') { config.sessaoML = ''; render(); return; }
  if (acao === 'exportar') { exportar(); return; }

  const reg = await regAtual();
  if (!reg) return;
  if (acao === 'escolher-ml') {
    reg.ml.escolhida = reg.ml.escolhida === alvo.dataset.id ? null : alvo.dataset.id;
    await db.salvar('registros', reg); render();
  } else if (acao === 'carrinho') {
    const loja = alvo.dataset.loja;
    if (loja === 'ml' && !ofertaML(reg)) { avisar('Escolha primeiro um anúncio do Mercado Livre.'); return; }
    if (loja === 'amazon' && !reg.amazon?.preco) { avisar('Anote primeiro o preço da Amazon.'); return; }
    reg.carrinho = reg.carrinho === loja ? null : loja;
    await db.salvar('registros', reg);
    if (reg.carrinho) avisar(`Adicionado ao carrinho: ${LOJAS[loja].nome}`);
    render();
  } else if (acao === 'excluir') {
    if (!window.confirm('Excluir este item do histórico?')) return;
    await db.remover('registros', reg.id);
    location.hash = estado.voltarPara || '#registrar';
  }
});

conteudo.addEventListener('keydown', (ev) => {
  if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.matches('.oferta[role=button]')) { ev.preventDefault(); ev.target.click(); }
  if (ev.key === 'Enter' && ev.target.id === 'fala' && !ev.shiftKey) { ev.preventDefault(); $('[data-acao=interpretar]').click(); }
});

conteudo.addEventListener('input', (ev) => {
  if (ev.target.id === 'hist-busca') { estado.histBusca = ev.target.value; render(); return; }
  if (ev.target.id === 'fala') { estado.textoFala = ev.target.value; return; }
  if (ev.target.closest('#form-rascunho')) {
    estado.rascunho = { ...lerFormularioRascunho(), editado: true };
    const r = estado.rascunho;
    const u = precoUnitario(r.preco, r.quantidade, r.unidade, r.embalagens);
    $('#previa-unit').innerHTML = u ? `Preço unitário: <b>${brl(u.valor)}</b> ${u.rotulo}` : 'Informe tamanho e unidade para comparar pelo preço unitário.';
  }
});

conteudo.addEventListener('change', async (ev) => {
  if (ev.target.id === 'importar' && ev.target.files?.[0]) importar(ev.target.files[0]);
  if (ev.target.closest('#form-rascunho')) estado.rascunho = { ...lerFormularioRascunho(), editado: true };
});

conteudo.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const f = ev.target;
  const d = new FormData(f);
  if (f.id === 'form-rascunho') { salvarRascunho(); return; }
  if (f.id === 'form-pin') {
    config.pin = String(d.get('pin') || '').trim();
    await carregarStatus(); avisar('PIN salvo.'); render(); processarPendentes(); return;
  }
  const reg = await regAtual();
  if (!reg) return;
  if (f.id === 'form-busca-ml') {
    reg.ml = { ...(reg.ml || {}), consulta: String(d.get('consulta') || '').trim() || reg.busca };
    await db.salvar('registros', reg);
    await compararML(reg, { forcar: true });
  } else if (f.id === 'form-amazon') {
    const link = String(d.get('link') || '').trim();
    let asin = asinDoLink(link);
    if (link && !asin && navigator.onLine) {
      try { asin = (await api.asinAmazon(link)).asin; } catch { avisar('Não achei o código do produto nesse link.'); }
    }
    const preco = numCampo(d.get('preco'));
    reg.amazon = preco ? {
      preco,
      quantidade: numCampo(d.get('quantidade')),
      unidade: d.get('unidade') || null,
      embalagens: Math.max(1, parseInt(d.get('embalagens'), 10) || 1),
      link: link || null,
      asin: asin || null,
      prime: d.get('prime') === 'on',
      atualizadoEm: new Date().toISOString(),
    } : null;
    await db.salvar('registros', reg);
    avisar(preco ? 'Preço da Amazon salvo.' : 'Preço da Amazon removido.');
    render();
  } else if (f.id === 'form-fisico') {
    reg.preco = numCampo(d.get('preco'));
    reg.quantidade = numCampo(d.get('quantidade'));
    reg.unidade = d.get('unidade') || null;
    reg.embalagens = Math.max(1, parseInt(d.get('embalagens'), 10) || 1);
    reg.busca = textoBusca(reg);
    await db.salvar('registros', reg);
    avisar('Salvo.'); render();
  }
});

// ---------------------------------------------------------------- login do ML com pareamento
function conectarML() {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  const par = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  try { localStorage.setItem('mlPar', JSON.stringify({ par, t: Date.now() })); } catch { /* */ }
  const url = urlLoginML(par);
  const janela = window.open(url, '_blank');
  if (!janela) location.href = url;
  esperarPareamento();
}

let timerPar;
async function esperarPareamento() {
  clearTimeout(timerPar);
  let dados = null;
  try { dados = JSON.parse(localStorage.getItem('mlPar') || 'null'); } catch { /* */ }
  if (!dados) return;
  if (config.sessaoML || Date.now() - dados.t > 10 * 60 * 1000) { localStorage.removeItem('mlPar'); return; }
  try {
    const r = await api.buscarPareamento(dados.par);
    config.sessaoML = r.sessao;
    localStorage.removeItem('mlPar');
    avisar('Mercado Livre conectado! ✅');
    render();
    processarPendentes();
    return;
  } catch { /* ainda não autorizou */ }
  timerPar = setTimeout(esperarPareamento, 3000);
}

// ---------------------------------------------------------------- backup
async function exportar() {
  const dados = { app: 'comparador-precos', versao: 1, exportadoEm: new Date().toISOString(),
    registros: await db.todos('registros'), visitas: await db.todos('visitas') };
  const nome = `comparador-precos-${new Date().toISOString().slice(0, 10)}.json`;
  const arquivo = new File([JSON.stringify(dados, null, 1)], nome, { type: 'application/json' });
  if (navigator.canShare?.({ files: [arquivo] })) {
    try { await navigator.share({ files: [arquivo], title: 'Backup do Comparador de Preços' }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(arquivo);
  a.download = nome;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

async function importar(arquivo) {
  try {
    const dados = JSON.parse(await arquivo.text());
    if (dados.app !== 'comparador-precos') throw new Error('arquivo inválido');
    for (const v of dados.visitas || []) await db.salvar('visitas', v); // eslint-disable-line no-await-in-loop
    for (const r of dados.registros || []) await db.salvar('registros', r); // eslint-disable-line no-await-in-loop
    avisar(`${(dados.registros || []).length} registros importados.`);
    render();
  } catch (e) { avisar(`Não foi possível importar: ${e.message}`); }
}

// ---------------------------------------------------------------- inicialização
async function carregarStatus() {
  if (!navigator.onLine) return;
  try { estado.servidor = await api.status(); } catch { estado.servidor = null; }
}

function atualizarRede() {
  $('#status-rede').hidden = navigator.onLine;
  if (navigator.onLine) { carregarStatus().then(processarPendentes); }
}

window.addEventListener('hashchange', () => { window.scrollTo(0, 0); render(); });
window.addEventListener('online', atualizarRede);
window.addEventListener('offline', atualizarRede);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    // a sessão pode ter sido gravada pelo retorno do login nesta mesma janela
    esperarPareamento();
    processarPendentes();
    if (location.hash === '#ajustes') render();
  }
});

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => { /* sem offline */ });
}

(async function iniciar() {
  db.pedirPersistencia();
  $('#status-rede').hidden = navigator.onLine;
  await render();
  await carregarStatus();
  await render();
  esperarPareamento();
  processarPendentes();
  setInterval(processarPendentes, 90 * 1000);
}());
