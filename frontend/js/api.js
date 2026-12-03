// Chamadas ao servidor. Credenciais do ML e da IA ficam só no servidor;
// aqui guardamos apenas a sessão criptografada e o PIN do app.

function ler(chave) { try { return localStorage.getItem(chave) || ''; } catch { return ''; } }
function gravar(chave, valor) {
  try { valor ? localStorage.setItem(chave, valor) : localStorage.removeItem(chave); } catch { /* modo privado */ }
}

export const config = {
  get pin() { return ler('appPin'); },
  set pin(v) { gravar('appPin', v); },
  get sessaoML() { return ler('mlSessao'); },
  set sessaoML(v) { gravar('mlSessao', v); },
};

export class ErroAPI extends Error {
  constructor(status, mensagem) { super(mensagem); this.status = status; }
}

async function chamar(caminho, opcoes = {}) {
  const headers = { ...(opcoes.headers || {}) };
  if (config.pin) headers['X-App-Pin'] = config.pin;
  if (config.sessaoML) headers['X-ML-Sessao'] = config.sessaoML;
  let resp;
  try {
    resp = await fetch(caminho, { ...opcoes, headers, signal: AbortSignal.timeout?.(25000) });
  } catch {
    throw new ErroAPI(0, 'Sem conexão');
  }
  const nova = resp.headers.get('X-ML-Sessao-Nova');
  if (nova) config.sessaoML = nova;
  if (!resp.ok) {
    let msg = `Erro ${resp.status}`;
    try { msg = (await resp.json()).detail || msg; } catch { /* sem corpo */ }
    throw new ErroAPI(resp.status, msg);
  }
  return resp.json();
}

export const api = {
  status: () => chamar('/api/status'),
  buscarML: (params) => chamar(`/api/ml/buscar?${new URLSearchParams(
    Object.entries(params).filter(([, v]) => v !== null && v !== undefined && v !== ''))}`),
  interpretar: (texto) => chamar('/api/interpretar', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ texto }),
  }),
  asinAmazon: (url) => chamar(`/api/amazon/asin?${new URLSearchParams({ url })}`),
  buscarPareamento: (par) => chamar(`/api/ml/par/${encodeURIComponent(par)}`),
};

export function urlLoginML(par) {
  return `/api/ml/login?${new URLSearchParams({ pin: config.pin, par })}`;
}
