"""Prova de conceito: OAuth com o Mercado Livre + busca no site MLB.

Uso:
    python scripts/poc_mercadolivre.py "arroz camil 5kg"

Na primeira execução mostra a URL de autorização; depois de autorizar, cole o
valor de `code` que aparece na URL de redirecionamento. O token é salvo em
backend/.tokens.json e renovado automaticamente com o refresh_token.
"""
from __future__ import annotations

import json
import os
import sys
import time
from pathlib import Path
from urllib.parse import urlencode

import httpx
from dotenv import load_dotenv

BACKEND_DIR = Path(__file__).resolve().parent.parent
TOKENS_FILE = BACKEND_DIR / ".tokens.json"
AUTH_URL = "https://auth.mercadolivre.com.br/authorization"
TOKEN_URL = "https://api.mercadolibre.com/oauth/token"
SEARCH_URL = "https://api.mercadolibre.com/sites/MLB/search"

load_dotenv(BACKEND_DIR / ".env")
CLIENT_ID = os.environ.get("ML_CLIENT_ID", "")
CLIENT_SECRET = os.environ.get("ML_CLIENT_SECRET", "")
REDIRECT_URI = os.environ.get("ML_REDIRECT_URI", "")


def salvar_tokens(dados: dict) -> dict:
    dados["expires_at"] = time.time() + int(dados.get("expires_in", 0)) - 60
    TOKENS_FILE.write_text(json.dumps(dados, indent=2), encoding="utf-8")
    return dados


def trocar_code(code: str) -> dict:
    resp = httpx.post(
        TOKEN_URL,
        data={
            "grant_type": "authorization_code",
            "client_id": CLIENT_ID,
            "client_secret": CLIENT_SECRET,
            "code": code,
            "redirect_uri": REDIRECT_URI,
        },
        headers={"Accept": "application/json"},
    )
    resp.raise_for_status()
    return salvar_tokens(resp.json())


def renovar(refresh_token: str) -> dict:
    resp = httpx.post(
        TOKEN_URL,
        data={
            "grant_type": "refresh_token",
            "client_id": CLIENT_ID,
            "client_secret": CLIENT_SECRET,
            "refresh_token": refresh_token,
        },
        headers={"Accept": "application/json"},
    )
    resp.raise_for_status()
    return salvar_tokens(resp.json())


def obter_token() -> str:
    if TOKENS_FILE.exists():
        dados = json.loads(TOKENS_FILE.read_text(encoding="utf-8"))
        if time.time() < dados.get("expires_at", 0):
            return dados["access_token"]
        if dados.get("refresh_token"):
            return renovar(dados["refresh_token"])["access_token"]

    params = urlencode(
        {"response_type": "code", "client_id": CLIENT_ID, "redirect_uri": REDIRECT_URI}
    )
    print("Abra no navegador e autorize o app:\n")
    print(f"  {AUTH_URL}?{params}\n")
    code = input("Cole aqui o valor de 'code' da URL de redirecionamento: ").strip()
    return trocar_code(code)["access_token"]


def buscar(termo: str, token: str, limite: int = 5) -> list[dict]:
    resp = httpx.get(
        SEARCH_URL,
        params={"q": termo, "limit": limite},
        headers={"Authorization": f"Bearer {token}"},
    )
    if resp.status_code >= 400:
        print(f"Erro {resp.status_code} na busca: {resp.text}")
        resp.raise_for_status()
    return resp.json().get("results", [])


def main() -> None:
    if not (CLIENT_ID and CLIENT_SECRET and REDIRECT_URI):
        sys.exit("Preencha ML_CLIENT_ID, ML_CLIENT_SECRET e ML_REDIRECT_URI em backend/.env")
    termo = " ".join(sys.argv[1:]) or "arroz camil 5kg"
    itens = buscar(termo, obter_token())
    if not itens:
        print("Nenhum resultado.")
        return
    for item in itens:
        frete = item.get("shipping", {}) or {}
        selos = []
        if frete.get("free_shipping"):
            selos.append("frete grátis")
        if frete.get("logistic_type") == "fulfillment":
            selos.append("Full")
        preco = f"R$ {item.get('price', 0):.2f}"
        if item.get("original_price"):
            preco += f" (de R$ {item['original_price']:.2f})"
        print(f"- {item.get('title')}\n  {preco}  {' | '.join(selos)}\n  {item.get('permalink')}")


if __name__ == "__main__":
    main()
