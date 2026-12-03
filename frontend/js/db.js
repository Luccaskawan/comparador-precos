// Armazenamento local no celular (IndexedDB). Tudo funciona offline.
const NOME = 'comparador-precos';
const VERSAO = 1;
let conexao;

function abrir() {
  if (conexao) return conexao;
  conexao = new Promise((ok, erro) => {
    const req = indexedDB.open(NOME, VERSAO);
    req.onupgradeneeded = () => {
      const db = req.result;
      const reg = db.createObjectStore('registros', { keyPath: 'id' });
      reg.createIndex('visita', 'visitaId');
      reg.createIndex('criadoEm', 'criadoEm');
      db.createObjectStore('visitas', { keyPath: 'id' });
    };
    req.onsuccess = () => ok(req.result);
    req.onerror = () => erro(req.error);
  });
  return conexao;
}

async function tx(store, modo, fn) {
  const db = await abrir();
  return new Promise((ok, erro) => {
    const t = db.transaction(store, modo);
    const s = t.objectStore(store);
    const r = fn(s);
    t.oncomplete = () => ok(r && 'result' in r ? r.result : r);
    t.onerror = () => erro(t.error);
  });
}

export const salvar = (store, obj) => tx(store, 'readwrite', (s) => s.put(obj)).then(() => obj);
export const obter = (store, id) => tx(store, 'readonly', (s) => s.get(id));
export const todos = (store) => tx(store, 'readonly', (s) => s.getAll());
export const remover = (store, id) => tx(store, 'readwrite', (s) => s.delete(id));
export const limpar = (store) => tx(store, 'readwrite', (s) => s.clear());

export function novoId() {
  return (crypto.randomUUID && crypto.randomUUID()) ||
    `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

// Pede ao iOS para não apagar os dados do app por falta de uso.
export async function pedirPersistencia() {
  try { if (navigator.storage?.persist) await navigator.storage.persist(); } catch { /* sem suporte */ }
}
