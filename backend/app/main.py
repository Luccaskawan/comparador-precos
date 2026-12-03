"""API do comparador de preços + hospedagem do PWA."""
from __future__ import annotations

import hmac
import logging
import os
import re
import time
from contextlib import asynccontextmanager
from pathlib import Path

import httpx
from dotenv import load_dotenv
from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request, Response
from fastapi.responses import HTMLResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from . import mercadolivre as ml
from .ia import IA
from .unidades import Medida, medida_do_texto

BACKEND_DIR = Path(__file__).resolve().parent.parent
FRONTEND_DIR = Path(os.environ.get("FRONTEND_DIR", BACKEND_DIR.parent / "frontend"))
load_dotenv(BACKEND_DIR / ".env")
logging.basicConfig(level=logging.INFO)
log = logging.getLogger("comparador")

_FATORES = {"kg": ("kg", 1.0), "g": ("kg", 0.001), "l": ("L", 1.0), "ml": ("L", 0.001), "un": ("un", 1.0)}


def _cfg_ml() -> ml.ConfigML:
    return ml.ConfigML(
        client_id=os.environ.get("ML_CLIENT_ID", ""),
        client_secret=os.environ.get("ML_CLIENT_SECRET", ""),
        redirect_uri=os.environ.get("ML_REDIRECT_URI", ""),
        secret_key=os.environ.get("SECRET_KEY", "") or "dev-inseguro-troque-a-SECRET_KEY",
    )


@asynccontextmanager
async def vida(app: FastAPI):
    app.state.http = httpx.AsyncClient(timeout=15)
    app.state.ia = IA(os.environ.get("ANTHROPIC_API_KEY", ""))
    if not os.environ.get("SECRET_KEY"):
        log.warning("SECRET_KEY não definida: use uma chave própria em produção")
    yield
    await app.state.http.aclose()


app = FastAPI(title="Comparador de Preços", lifespan=vida)


def exigir_pin(x_app_pin: str = Header(default="")) -> None:
    pin = os.environ.get("APP_PIN", "")
    if pin and not hmac.compare_digest(x_app_pin, pin):
        raise HTTPException(401, "PIN inválido")


@app.get("/health")
def health() -> dict:
    return {"status": "ok"}


@app.get("/api/status", dependencies=[Depends(exigir_pin)])
def status(request: Request) -> dict:
    return {
        "mercado_livre": _cfg_ml().configurado,
        "ia": request.app.state.ia.ativa,
        "pin": bool(os.environ.get("APP_PIN")),
    }


# ---------- Mercado Livre: login ----------

# No iPhone, o app instalado na tela de início e o Safari não compartilham dados.
# Por isso o app cria um código de pareamento aleatório antes do login, e depois
# busca a sessão por esse código. Fica só na memória, por poucos minutos.
_PARES: dict[str, tuple[str, float]] = {}
_RE_PAR = re.compile(r"^[A-Za-z0-9_-]{24,64}$")
_PAR_TTL = 600


def _limpar_pares() -> None:
    agora = time.time()
    for k in [k for k, (_, t) in _PARES.items() if agora - t > _PAR_TTL]:
        _PARES.pop(k, None)


@app.get("/api/ml/login")
def ml_login(pin: str = "", par: str = "") -> RedirectResponse:
    exigir_pin(pin)
    cfg = _cfg_ml()
    if not cfg.configurado:
        raise HTTPException(503, "Mercado Livre não configurado no servidor")
    if par and not _RE_PAR.match(par):
        raise HTTPException(400, "código de pareamento inválido")
    return RedirectResponse(ml.url_autorizacao(cfg, par))


@app.get("/api/ml/par/{par}", dependencies=[Depends(exigir_pin)])
def ml_par(par: str) -> dict:
    _limpar_pares()
    item = _PARES.pop(par, None)
    if not item:
        raise HTTPException(404, "ainda não conectado")
    return {"sessao": item[0]}


_PAGINA_RETORNO = """<!doctype html><html lang="pt-BR"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Mercado Livre</title>
<body style="font-family:system-ui;padding:24px">{corpo}<script>{script}</script></body></html>"""


@app.get("/api/ml/callback", response_class=HTMLResponse)
async def ml_callback(request: Request, code: str = "", state: str = "", error: str = "") -> HTMLResponse:
    if error or not code:
        corpo = f"<p>Login no Mercado Livre não concluído ({error or 'sem código'}).</p><a href='/'>Voltar</a>"
        return HTMLResponse(_PAGINA_RETORNO.format(corpo=corpo, script=""), status_code=400)
    try:
        sessao, par = await ml.trocar_code(_cfg_ml(), code, state, request.app.state.http)
    except (ml.SessaoInvalida, ml.ErroML) as exc:
        corpo = f"<p>Falha ao conectar: {exc}</p><a href='/'>Voltar</a>"
        return HTMLResponse(_PAGINA_RETORNO.format(corpo=corpo, script=""), status_code=400)
    if par:
        _limpar_pares()
        _PARES[par] = (sessao, time.time())
    # A sessão é criptografada; o celular só a guarda e reenvia.
    corpo = ("<p><b>Mercado Livre conectado!</b></p><p>Se você usa o app pela tela de início, "
             "pode fechar esta janela e voltar para ele.</p><p><a href='/#ajustes'>Abrir o app</a></p>")
    script = (f"try{{localStorage.setItem('mlSessao',{sessao!r});}}catch(e){{}}"
              "setTimeout(function(){location.replace('/#ajustes');},2500);")
    return HTMLResponse(_PAGINA_RETORNO.format(corpo=corpo, script=script))


# ---------- Mercado Livre: busca ----------

def _medida_alvo(quantidade: float | None, unidade: str | None, embalagens: int) -> Medida | None:
    if not quantidade or not unidade or unidade.lower() not in _FATORES:
        return None
    base, fator = _FATORES[unidade.lower()]
    return Medida(quantidade * fator, base, max(embalagens, 1))


@app.get("/api/ml/buscar", dependencies=[Depends(exigir_pin)])
async def ml_buscar(
    request: Request,
    response: Response,
    q: str = Query(min_length=2, max_length=200),
    produto: str = "",
    quantidade: float | None = None,
    unidade: str | None = None,
    embalagens: int = 1,
    x_ml_sessao: str = Header(default=""),
) -> dict:
    cfg = _cfg_ml()
    if not cfg.configurado:
        raise HTTPException(503, "Mercado Livre não configurado no servidor")
    http = request.app.state.http
    try:
        token, nova = await ml.token_valido(cfg, x_ml_sessao, http)
        ofertas, fonte = await ml.buscar(q, token, http)
    except ml.SessaoInvalida:
        raise HTTPException(401, "Conecte sua conta do Mercado Livre em Ajustes")
    except ml.ErroML as exc:
        log.warning("%s", exc)
        raise HTTPException(502, str(exc))
    except httpx.HTTPError as exc:
        raise HTTPException(504, f"Sem resposta do Mercado Livre: {exc.__class__.__name__}")
    if nova:
        response.headers["X-ML-Sessao-Nova"] = nova

    alvo = _medida_alvo(quantidade, unidade, embalagens) or medida_do_texto(q)
    ia: IA = request.app.state.ia
    if ia.ativa and ofertas:
        ordem = await ia.ordenar_equivalentes(produto or q, [o.titulo for o in ofertas[:15]])
        if ordem is not None:
            for pos, i in enumerate(ordem):
                ofertas[i].extras["ia"] = pos
    ranqueadas = ml.ranquear(ofertas, produto or q, alvo)
    return {"fonte": fonte, "ofertas": [o.como_dict() for o in ranqueadas]}


# ---------- Amazon ----------

_HOSTS_AMAZON = {"amzn.to", "a.co", "amzn.com", "www.amazon.com.br", "amazon.com.br", "amzn.eu"}
_RE_ASIN = re.compile(r"/(?:dp|gp/product|gp/aw/d|product)/([A-Z0-9]{10})(?=[/?#]|$)", re.I)


@app.get("/api/amazon/asin", dependencies=[Depends(exigir_pin)])
async def amazon_asin(request: Request, url: str = Query(max_length=600)) -> dict:
    """Descobre o ASIN de um link compartilhado (inclusive a.co / amzn.to).

    Só segue redirecionamentos lendo o cabeçalho Location; não baixa páginas da Amazon.
    """
    atual = url.strip()
    for _ in range(5):
        alvo = httpx.URL(atual)
        if alvo.scheme != "https" or alvo.host not in _HOSTS_AMAZON:
            raise HTTPException(400, "link não é da Amazon")
        m = _RE_ASIN.search(alvo.path)
        if m:
            return {"asin": m.group(1).upper(), "url": f"https://www.amazon.com.br/dp/{m.group(1).upper()}"}
        try:
            r = await request.app.state.http.head(atual, follow_redirects=False)
        except httpx.HTTPError:
            raise HTTPException(504, "sem resposta do link")
        destino = r.headers.get("location")
        if not destino:
            break
        atual = str(alvo.join(destino))
    raise HTTPException(404, "ASIN não encontrado no link")


# ---------- IA ----------

class Fala(BaseModel):
    texto: str


@app.post("/api/interpretar", dependencies=[Depends(exigir_pin)])
async def interpretar(fala: Fala, request: Request) -> dict:
    ia: IA = request.app.state.ia
    if not ia.ativa:
        raise HTTPException(503, "IA não configurada")
    dados = await ia.interpretar(fala.texto[:500])
    if not dados:
        raise HTTPException(502, "IA indisponível")
    return dados


# ---------- PWA ----------

if FRONTEND_DIR.is_dir():
    app.mount("/", StaticFiles(directory=FRONTEND_DIR, html=True), name="frontend")
