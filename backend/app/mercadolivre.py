"""Integração com a API oficial do Mercado Livre.

O token OAuth do usuário não fica em disco no servidor (hospedagens gratuitas
apagam o disco ao reiniciar). Ele é criptografado com a SECRET_KEY e guardado
no celular como uma "sessão" opaca; o celular não consegue lê-lo, só reenviá-lo.
O client_secret nunca sai do servidor.
"""
from __future__ import annotations

import base64
import hashlib
import json
import time
from dataclasses import dataclass, field
from urllib.parse import urlencode

import httpx
from cryptography.fernet import Fernet, InvalidToken

from .unidades import Medida, medida_do_texto, normalizar, preco_unitario

AUTH_URL = "https://auth.mercadolivre.com.br/authorization"
API = "https://api.mercadolibre.com"


class SessaoInvalida(Exception):
    """Sessão ausente, adulterada ou expirada sem refresh: precisa reconectar."""


class ErroML(Exception):
    def __init__(self, status: int, mensagem: str):
        super().__init__(f"Mercado Livre respondeu {status}: {mensagem}")
        self.status = status


def _fernet(secret_key: str) -> Fernet:
    chave = base64.urlsafe_b64encode(hashlib.sha256(secret_key.encode()).digest())
    return Fernet(chave)


def selar(dados: dict, secret_key: str) -> str:
    return _fernet(secret_key).encrypt(json.dumps(dados).encode()).decode()


def abrir(selado: str, secret_key: str, ttl: int | None = None) -> dict:
    try:
        return json.loads(_fernet(secret_key).decrypt(selado.encode(), ttl=ttl))
    except (InvalidToken, ValueError) as exc:
        raise SessaoInvalida("sessão inválida") from exc


@dataclass
class ConfigML:
    client_id: str
    client_secret: str
    redirect_uri: str
    secret_key: str

    @property
    def configurado(self) -> bool:
        return bool(self.client_id and self.client_secret and self.redirect_uri)


def url_autorizacao(cfg: ConfigML, par: str = "") -> str:
    estado = selar({"t": time.time(), "par": par}, cfg.secret_key)
    params = {"response_type": "code", "client_id": cfg.client_id,
              "redirect_uri": cfg.redirect_uri, "state": estado}
    return f"{AUTH_URL}?{urlencode(params)}"


def _sessao_de_token(resp: dict, cfg: ConfigML) -> str:
    dados = {
        "access_token": resp["access_token"],
        "refresh_token": resp.get("refresh_token"),
        "expira_em": time.time() + int(resp.get("expires_in", 21600)) - 120,
        "user_id": resp.get("user_id"),
    }
    return selar(dados, cfg.secret_key)


async def trocar_code(cfg: ConfigML, code: str, estado: str,
                      http: httpx.AsyncClient) -> tuple[str, str]:
    """Devolve (sessao, par). O estado prova que o login começou neste servidor."""
    par = abrir(estado, cfg.secret_key, ttl=900).get("par", "")
    r = await http.post(f"{API}/oauth/token", data={
        "grant_type": "authorization_code", "client_id": cfg.client_id,
        "client_secret": cfg.client_secret, "code": code, "redirect_uri": cfg.redirect_uri,
    }, headers={"Accept": "application/json"})
    if r.status_code >= 400:
        raise ErroML(r.status_code, r.text[:300])
    return _sessao_de_token(r.json(), cfg), par


async def token_valido(cfg: ConfigML, sessao: str, http: httpx.AsyncClient) -> tuple[str, str | None]:
    """Devolve (access_token, nova_sessao_ou_None)."""
    if not sessao:
        raise SessaoInvalida("sem sessão")
    dados = abrir(sessao, cfg.secret_key)
    if time.time() < dados.get("expira_em", 0):
        return dados["access_token"], None
    if not dados.get("refresh_token"):
        raise SessaoInvalida("token expirado")
    r = await http.post(f"{API}/oauth/token", data={
        "grant_type": "refresh_token", "client_id": cfg.client_id,
        "client_secret": cfg.client_secret, "refresh_token": dados["refresh_token"],
    }, headers={"Accept": "application/json"})
    if r.status_code in (400, 401):
        raise SessaoInvalida("refresh recusado")
    if r.status_code >= 400:
        raise ErroML(r.status_code, r.text[:300])
    nova = _sessao_de_token(r.json(), cfg)
    return abrir(nova, cfg.secret_key)["access_token"], nova


@dataclass
class Oferta:
    id: str
    titulo: str
    preco: float
    preco_original: float | None
    link: str
    frete_gratis: bool = False
    full: bool = False
    imagem: str | None = None
    quantidade: float | None = None
    unidade: str | None = None
    embalagens: int = 1
    preco_unitario: float | None = None
    pontuacao: float = 0.0
    extras: dict = field(default_factory=dict)

    def como_dict(self) -> dict:
        d = self.__dict__.copy()
        d.pop("extras")
        return d


def _oferta_de_item(item: dict) -> Oferta | None:
    preco = item.get("price")
    if not preco:
        return None
    frete = item.get("shipping") or {}
    titulo = item.get("title") or ""
    return Oferta(
        id=str(item.get("id", "")),
        titulo=titulo,
        preco=float(preco),
        preco_original=float(item["original_price"]) if item.get("original_price") else None,
        link=item.get("permalink") or f"https://produto.mercadolivre.com.br/{item.get('id', '')}",
        frete_gratis=bool(frete.get("free_shipping")),
        full=frete.get("logistic_type") == "fulfillment",
        imagem=(item.get("thumbnail") or "").replace("http://", "https://") or None,
    )


async def _buscar_sites(q: str, token: str, http: httpx.AsyncClient) -> list[Oferta] | None:
    r = await http.get(f"{API}/sites/MLB/search", params={"q": q, "limit": 20},
                       headers={"Authorization": f"Bearer {token}"})
    if r.status_code in (401, 403):
        return None  # sem permissão para esta rota: usar o catálogo
    if r.status_code >= 400:
        raise ErroML(r.status_code, r.text[:300])
    return [o for o in map(_oferta_de_item, r.json().get("results", [])) if o]


async def _buscar_catalogo(q: str, token: str, http: httpx.AsyncClient) -> list[Oferta]:
    """Plano B: busca no catálogo (/products/search) e pega o vencedor de cada produto."""
    h = {"Authorization": f"Bearer {token}"}
    r = await http.get(f"{API}/products/search",
                       params={"status": "active", "site_id": "MLB", "q": q, "limit": 8}, headers=h)
    if r.status_code >= 400:
        raise ErroML(r.status_code, r.text[:300])
    ofertas: list[Oferta] = []
    for prod in r.json().get("results", [])[:8]:
        pid = prod.get("id")
        nome = prod.get("name") or ""
        item = prod.get("buy_box_winner")
        if not item:
            ri = await http.get(f"{API}/products/{pid}/items", params={"limit": 1}, headers=h)
            if ri.status_code >= 400:
                continue
            itens = ri.json().get("results", [])
            item = itens[0] if itens else None
        if not item:
            continue
        item = {**item, "title": nome, "permalink": f"https://www.mercadolivre.com.br/p/{pid}"}
        if not item.get("thumbnail") and prod.get("pictures"):
            item["thumbnail"] = prod["pictures"][0].get("url")
        oferta = _oferta_de_item(item)
        if oferta:
            oferta.id = pid
            ofertas.append(oferta)
    return ofertas


async def buscar(q: str, token: str, http: httpx.AsyncClient) -> tuple[list[Oferta], str]:
    """Busca ofertas. Devolve (ofertas, fonte)."""
    ofertas = await _buscar_sites(q, token, http)
    if ofertas is not None:
        return ofertas, "busca"
    return await _buscar_catalogo(q, token, http), "catalogo"


def ranquear(ofertas: list[Oferta], consulta: str, alvo: Medida | None, limite: int = 5) -> list[Oferta]:
    """Calcula preço unitário e ordena por semelhança com o produto procurado."""
    usou_ia = any("ia" in o.extras for o in ofertas)
    termos = {t for t in normalizar(consulta).split() if len(t) > 1}
    for o in ofertas:
        m = medida_do_texto(o.titulo)
        if m:
            o.quantidade, o.unidade, o.embalagens = m.quantidade, m.unidade, m.embalagens
            o.preco_unitario = preco_unitario(o.preco, m)
        palavras = set(normalizar(o.titulo).split())
        acertos = sum(1 for t in termos if t in palavras or any(p.startswith(t) for p in palavras))
        pont = acertos / max(len(termos), 1)
        if alvo and m:
            if m.unidade == alvo.unidade:
                pont += 0.3
                if abs(m.quantidade - alvo.quantidade) < 1e-9:
                    pont += 0.2
            else:
                pont -= 0.3
        if usou_ia:
            pos = o.extras.get("ia")
            pont += 1.0 - 0.05 * pos if pos is not None else -1.0
        o.pontuacao = round(pont, 3)
    ordenadas = sorted(ofertas, key=lambda o: (-o.pontuacao, o.preco_unitario or o.preco))
    return ordenadas[:limite]
