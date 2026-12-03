// Interpreta a fala/texto do usuário sem precisar de internet.
// Ex.: "arroz camil 5 quilos 25,90" -> {produto:"arroz camil", quantidade:5, unidade:"kg", preco:25.9}

const NUMEROS = {
  zero: 0, um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5, seis: 6, sete: 7,
  oito: 8, nove: 9, dez: 10, onze: 11, doze: 12, treze: 13, quatorze: 14, catorze: 14,
  quinze: 15, dezesseis: 16, dezessete: 17, dezoito: 18, dezenove: 19, vinte: 20, trinta: 30,
  quarenta: 40, cinquenta: 50, sessenta: 60, setenta: 70, oitenta: 80, noventa: 90, cem: 100,
  cento: 100, duzentos: 200, duzentas: 200, trezentos: 300, quatrocentos: 400, quinhentos: 500,
  quinhentas: 500, seiscentos: 600, setecentos: 700, oitocentos: 800, novecentos: 900, mil: 1000,
};

// unidade falada -> unidade do app
const UNIDADES = {
  kg: 'kg', kgs: 'kg', quilo: 'kg', quilos: 'kg', kilo: 'kg', kilos: 'kg', quilograma: 'kg',
  quilogramas: 'kg', g: 'g', gr: 'g', grs: 'g', grama: 'g', gramas: 'g',
  l: 'L', lt: 'L', lts: 'L', litro: 'L', litros: 'L', ml: 'ml', mililitro: 'ml', mililitros: 'ml',
};
const ALT_UNID = Object.keys(UNIDADES).sort((a, b) => b.length - a.length).join('|');
const UNID_EMB = 'unidades|unidade|unid|un|und|latas|lata|garrafas|garrafa|rolos|rolo|pacotes|' +
  'saches|caixas|potes|pote|frascos|frasco|itens|pecas|ovos|duzia';

const PALAVRAS_VAZIAS = new Set(['custa', 'custando', 'por', 'preco', 'o', 'a', 'os', 'as', 'de', 'do',
  'da', 'e', 'reais', 'real', 'centavos', 'centavo', 'r$', 'ta', 'esta', 'eh', 'e', 'sai', 'saindo',
  'valor', 'com', 'no', 'na', 'cada']);

export function normalizar(texto) {
  return (texto || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/\s+/g, ' ').trim();
}

const num = (s) => parseFloat(String(s).replace(',', '.'));

// "vinte e cinco" junta (dezena + unidade); "cento e vinte" junta (centena + dezena)
function podeJuntar(atual, prox) {
  const dezenaRedonda = atual % 100 >= 20 && atual % 10 === 0;
  const centenaRedonda = atual >= 100 && atual % 100 === 0;
  return (dezenaRedonda && prox < 10) || (centenaRedonda && prox < 100);
}

// "vinte e cinco" -> "25", "meio quilo" -> "0.5 quilo"
function numerosPorExtenso(t) {
  t = t.replace(/\bmeio (quilo|kilo|litro)\b/g, '0.5 $1').replace(/\bmeia duzia\b/g, '6 unidades')
    .replace(/\buma duzia\b|\bduzia\b/g, '12 unidades');
  const palavras = t.split(' ');
  const saida = [];
  let i = 0;
  while (i < palavras.length) {
    if (palavras[i] in NUMEROS) {
      let total = 0; let atual = 0; let j = i;
      while (j < palavras.length) {
        const p = palavras[j];
        if (p in NUMEROS) {
          const v = NUMEROS[p];
          if (v === 1000) { atual = (atual || 1) * 1000; total += atual; atual = 0; } else atual += v;
          j++;
        } else if (p === 'e' && palavras[j + 1] in NUMEROS && podeJuntar(atual, NUMEROS[palavras[j + 1]])) {
          j++; // "vinte e cinco" = 25; "vinte e noventa" fica "20 e 90" (reais e centavos)
        } else break;
      }
      saida.push(String(total + atual));
      i = j;
    } else { saida.push(palavras[i]); i++; }
  }
  return saida.join(' ');
}

function extrairPreco(t) {
  const naoUnidade = `(?!\\s*(?:${ALT_UNID})\\b)`;
  const padroes = [
    // "r$ 25,90" / "r$25"
    [/r\$\s*(\d+(?:[.,]\d{1,2})?)/, (m) => num(m[1])],
    // "25 reais e 90 centavos" / "25 reais e 90" / "25 reais"
    [/(\d+(?:[.,]\d{1,2})?)\s*reais?(?:\s*e\s*(\d{1,2})(?:\s*centavos?)?)?/, (m) => num(m[1]) + (m[2] ? num(m[2]) / 100 : 0)],
    // "90 centavos"
    [/\b(\d{1,2})\s*centavos?\b/, (m) => num(m[1]) / 100],
    // "25,90" (vírgula com 2 casas, não seguida de unidade)
    [new RegExp(`(\\d+[.,]\\d{2})\\b${naoUnidade}`), (m) => num(m[1])],
    // "custa 25 e 90" / "por 25 e 90" / "25 e 90" no fim
    [new RegExp(`\\b(\\d+)\\s+e\\s+(\\d{1,2})\\b${naoUnidade}(?=\\s*$|\\s+(?:o|a|cada)\\b)`), (m) => num(m[1]) + num(m[2]) / 100],
    // "por 12" / "custa 12"
    [new RegExp(`\\b(?:custa|custando|por|preco|sai|saindo|valor)\\s+(\\d+(?:[.,]\\d{1,2})?)\\b${naoUnidade}`), (m) => num(m[1])],
  ];
  for (const [re, valor] of padroes) {
    const m = t.match(re);
    if (m) return { preco: Math.round(valor(m) * 100) / 100, resto: t.replace(m[0], ' ') };
  }
  // último número solto que não é medida nem quantidade de kit
  const soltos = [...t.matchAll(new RegExp(`\\b(\\d+(?:[.,]\\d{1,2})?)\\b${naoUnidade}(?!\\s*(?:${UNID_EMB}|x)\\b)`, 'g'))];
  const ultimo = soltos.at(-1);
  if (ultimo) {
    const antes = t.slice(0, ultimo.index);
    if (!/\b(?:kit|pack|pacote|caixa|fardo|tipo|com)\s*$/.test(antes)) {
      return { preco: num(ultimo[1]), resto: t.slice(0, ultimo.index) + ' ' + t.slice(ultimo.index + ultimo[0].length) };
    }
  }
  return { preco: null, resto: t };
}

function extrairMedida(t) {
  let quantidade = null; let unidade = null; let embalagens = 1;
  const reKit = new RegExp(`\\b(?:kit|pack|pacote|caixa|fardo|leve)\\s*(?:com|de)?\\s*(\\d+)\\b(?!\\s*(?:${ALT_UNID})\\b)` +
    `|\\b(\\d+)\\s*x\\s*(?=\\d)|\\b(\\d+)\\s*(?:${UNID_EMB})\\b`);
  const k = t.match(reKit);
  if (k) {
    embalagens = parseInt(k[1] || k[2] || k[3], 10) || 1;
    t = t.replace(k[0], ' ');
  }
  const m = t.match(new RegExp(`(\\d+(?:[.,]\\d+)?)\\s*(${ALT_UNID})\\b`));
  if (m) {
    quantidade = num(m[1]);
    unidade = UNIDADES[m[2]];
    t = t.replace(m[0], ' ');
  } else if (k) {
    quantidade = 1; unidade = 'un';
  } else {
    // "picanha 129,90 o quilo" = preço por kg
    const porUnidade = t.match(/\b(?:o|a|por|cada)\s+(quilo|kilo|kg|litro)\b/);
    if (porUnidade) {
      quantidade = 1; unidade = UNIDADES[porUnidade[1]];
      t = t.replace(porUnidade[0], ' ');
    }
  }
  return { quantidade, unidade, embalagens, resto: t };
}

export function interpretarFala(texto) {
  const original = (texto || '').trim();
  let t = normalizar(original).replace(/(\d)\s*,\s*(\d)/g, '$1,$2');
  t = numerosPorExtenso(t);
  const p = extrairPreco(t);
  const md = extrairMedida(p.resto);
  const palavras = md.resto.split(' ').filter(Boolean);
  while (palavras.length && PALAVRAS_VAZIAS.has(palavras[0])) palavras.shift();
  while (palavras.length && PALAVRAS_VAZIAS.has(palavras.at(-1))) palavras.pop();
  const produto = palavras.filter((w) => w !== 'r$').join(' ').replace(/\s+/g, ' ').trim();
  const r = {
    texto: original,
    produto,
    marca: null,
    quantidade: md.quantidade,
    unidade: md.unidade,
    embalagens: md.embalagens,
    preco: p.preco,
  };
  r.busca = textoBusca(r);
  return r;
}

export function textoBusca({ produto, marca, quantidade, unidade, embalagens }) {
  const partes = [produto];
  if (marca && !normalizar(produto).includes(normalizar(marca))) partes.push(marca);
  if (quantidade && unidade && unidade !== 'un') partes.push(`${String(quantidade).replace('.', ',')}${unidade}`);
  if (embalagens > 1) partes.push(`kit ${embalagens}`);
  return partes.filter(Boolean).join(' ');
}

const BASE = { kg: ['kg', 1], g: ['kg', 0.001], L: ['L', 1], ml: ['L', 0.001], un: ['un', 1] };

// Preço por kg, L ou unidade. Devolve null se não der para calcular.
export function precoUnitario(preco, quantidade, unidade, embalagens = 1) {
  if (!preco || !quantidade || !unidade || !BASE[unidade]) return null;
  const [base, fator] = BASE[unidade];
  const total = quantidade * fator * (embalagens || 1);
  if (total <= 0) return null;
  return { valor: preco / total, rotulo: `R$/${base}`, base };
}

export function brl(v) {
  if (v === null || v === undefined || Number.isNaN(v)) return '—';
  return v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

export function descricaoMedida({ quantidade, unidade, embalagens }) {
  const partes = [];
  if (embalagens > 1) partes.push(`${embalagens} ×`);
  if (quantidade && unidade && !(unidade === 'un' && embalagens > 1)) {
    partes.push(`${String(quantidade).replace('.', ',')} ${unidade}`);
  } else if (embalagens > 1) partes.push('un');
  return partes.join(' ');
}

export function asinDoLink(link) {
  const m = (link || '').match(/(?:\/dp\/|\/gp\/product\/|\/gp\/aw\/d\/|\/product\/)([A-Z0-9]{10})(?=[/?#]|$)/i);
  return m ? m[1].toUpperCase() : null;
}
