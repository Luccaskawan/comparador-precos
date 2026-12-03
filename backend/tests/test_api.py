import time

import httpx
import pytest
from fastapi.testclient import TestClient

from app import mercadolivre as ml
from app.main import app

CFG = dict(ML_CLIENT_ID="id", ML_CLIENT_SECRET="segredo",
           ML_REDIRECT_URI="https://x/api/ml/callback", SECRET_KEY="k" * 32)


@pytest.fixture
def cliente(monkeypatch):
    for k, v in CFG.items():
        monkeypatch.setenv(k, v)
    monkeypatch.delenv("APP_PIN", raising=False)
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    with TestClient(app) as c:
        yield c


def _usar_transporte(cliente, handler):
    cliente.app.state.http = httpx.AsyncClient(transport=httpx.MockTransport(handler))


def _sessao(expira_em=None):
    return ml.selar({"access_token": "TOK", "refresh_token": "REF",
                     "expira_em": expira_em or time.time() + 3600}, CFG["SECRET_KEY"])


ITENS = [
    {"id": "MLB1", "title": "Arroz Camil Tipo 1 5kg", "price": 29.9, "permalink": "https://ml/1",
     "shipping": {"free_shipping": True, "logistic_type": "fulfillment"}},
    {"id": "MLB2", "title": "Kit 2 Arroz Camil 5kg", "price": 50.0, "permalink": "https://ml/2",
     "shipping": {}},
    {"id": "MLB3", "title": "Panela de arroz elétrica", "price": 150.0, "permalink": "https://ml/3"},
]


def test_status(cliente):
    r = cliente.get("/api/status")
    assert r.json() == {"mercado_livre": True, "ia": False, "pin": False}


def test_pin(cliente, monkeypatch):
    monkeypatch.setenv("APP_PIN", "1234")
    assert cliente.get("/api/status").status_code == 401
    assert cliente.get("/api/status", headers={"X-App-Pin": "1234"}).status_code == 200


def test_buscar_sem_sessao(cliente):
    assert cliente.get("/api/ml/buscar", params={"q": "arroz"}).status_code == 401


def test_buscar_rota_sites(cliente):
    def handler(req):
        assert req.headers["Authorization"] == "Bearer TOK"
        assert req.url.path == "/sites/MLB/search"
        return httpx.Response(200, json={"results": ITENS})
    _usar_transporte(cliente, handler)
    r = cliente.get("/api/ml/buscar", params={"q": "arroz camil 5kg", "produto": "arroz camil",
                                              "quantidade": 5, "unidade": "kg"},
                    headers={"X-ML-Sessao": _sessao()})
    assert r.status_code == 200, r.text
    dados = r.json()
    assert dados["fonte"] == "busca"
    # empate de semelhança: o menor preço unitário vem primeiro
    assert [o["id"] for o in dados["ofertas"]][:2] == ["MLB2", "MLB1"]
    unidade = next(o for o in dados["ofertas"] if o["id"] == "MLB1")
    assert unidade["full"] and unidade["frete_gratis"]
    kit = next(o for o in dados["ofertas"] if o["id"] == "MLB2")
    assert kit["embalagens"] == 2 and kit["preco_unitario"] == pytest.approx(5.0)
    assert dados["ofertas"][-1]["id"] == "MLB3"


def test_buscar_plano_b_catalogo(cliente):
    def handler(req):
        if req.url.path == "/sites/MLB/search":
            return httpx.Response(403, json={"message": "forbidden"})
        if req.url.path == "/products/search":
            return httpx.Response(200, json={"results": [
                {"id": "MLB777", "name": "Arroz Camil 5kg", "buy_box_winner": None}]})
        if req.url.path == "/products/MLB777/items":
            return httpx.Response(200, json={"results": [
                {"item_id": "MLB9", "price": 27.5, "shipping": {"free_shipping": True}}]})
        return httpx.Response(404)
    _usar_transporte(cliente, handler)
    r = cliente.get("/api/ml/buscar", params={"q": "arroz camil 5kg"},
                    headers={"X-ML-Sessao": _sessao()})
    assert r.status_code == 200, r.text
    dados = r.json()
    assert dados["fonte"] == "catalogo"
    o = dados["ofertas"][0]
    assert o["preco"] == 27.5 and o["link"] == "https://www.mercadolivre.com.br/p/MLB777"
    assert o["preco_unitario"] == pytest.approx(5.5)


def test_refresh_devolve_nova_sessao(cliente):
    def handler(req):
        if req.url.path == "/oauth/token":
            assert b"grant_type=refresh_token" in req.content
            return httpx.Response(200, json={"access_token": "NOVO", "refresh_token": "R2",
                                             "expires_in": 21600})
        assert req.headers["Authorization"] == "Bearer NOVO"
        return httpx.Response(200, json={"results": ITENS[:1]})
    _usar_transporte(cliente, handler)
    r = cliente.get("/api/ml/buscar", params={"q": "arroz"},
                    headers={"X-ML-Sessao": _sessao(expira_em=time.time() - 10)})
    assert r.status_code == 200
    nova = r.headers["X-ML-Sessao-Nova"]
    assert ml.abrir(nova, CFG["SECRET_KEY"])["refresh_token"] == "R2"


def test_sessao_adulterada(cliente):
    r = cliente.get("/api/ml/buscar", params={"q": "arroz"}, headers={"X-ML-Sessao": "lixo"})
    assert r.status_code == 401


def test_login_e_callback(cliente):
    r = cliente.get("/api/ml/login", follow_redirects=False)
    assert r.status_code == 307
    loc = httpx.URL(r.headers["location"])
    estado = loc.params["state"]

    def handler(req):
        assert b"grant_type=authorization_code" in req.content
        return httpx.Response(200, json={"access_token": "A", "refresh_token": "B", "expires_in": 100})
    _usar_transporte(cliente, handler)
    r = cliente.get("/api/ml/callback", params={"code": "C", "state": estado})
    assert r.status_code == 200
    assert "localStorage.setItem('mlSessao'" in r.text
    # estado forjado é recusado
    r = cliente.get("/api/ml/callback", params={"code": "C", "state": "forjado"})
    assert r.status_code == 400


def test_interpretar_sem_ia(cliente):
    assert cliente.post("/api/interpretar", json={"texto": "arroz 25,90"}).status_code == 503


def test_serve_pwa(cliente):
    r = cliente.get("/")
    assert r.status_code == 200 and "<html" in r.text.lower()


def test_pareamento(cliente):
    par = "p" * 32
    r = cliente.get("/api/ml/login", params={"par": par}, follow_redirects=False)
    estado = httpx.URL(r.headers["location"]).params["state"]
    _usar_transporte(cliente, lambda req: httpx.Response(
        200, json={"access_token": "A", "refresh_token": "B", "expires_in": 100}))
    assert cliente.get(f"/api/ml/par/{par}").status_code == 404
    cliente.get("/api/ml/callback", params={"code": "C", "state": estado})
    r = cliente.get(f"/api/ml/par/{par}")
    assert r.status_code == 200 and ml.abrir(r.json()["sessao"], CFG["SECRET_KEY"])["access_token"] == "A"
    assert cliente.get(f"/api/ml/par/{par}").status_code == 404  # uso único


def test_amazon_asin(cliente):
    def handler(req):
        assert req.method == "HEAD" and req.url.host == "a.co"
        return httpx.Response(301, headers={"location": "https://www.amazon.com.br/Arroz/dp/B07XJ8C8F5?x=1"})
    _usar_transporte(cliente, handler)
    r = cliente.get("/api/amazon/asin", params={"url": "https://a.co/d/abc123"})
    assert r.json()["asin"] == "B07XJ8C8F5"
    r = cliente.get("/api/amazon/asin", params={"url": "https://www.amazon.com.br/dp/B000000001"})
    assert r.json()["asin"] == "B000000001"
    assert cliente.get("/api/amazon/asin", params={"url": "https://evil.com/dp/B000000001"}).status_code == 400
