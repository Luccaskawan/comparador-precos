"""Uso opcional do Claude: interpretar a fala e reordenar candidatos.

Sem ANTHROPIC_API_KEY o app continua funcionando: o celular interpreta a fala
com regras locais e o ranking usa só texto + unidade.
"""
from __future__ import annotations

import json
import logging

import anthropic

log = logging.getLogger(__name__)

MODELO = "claude-opus-5-5"

_ESQUEMA_ITEM = {
    "type": "object",
    "properties": {
        "produto": {"type": "string", "description": "Nome do produto, sem marca, quantidade ou preço"},
        "marca": {"type": ["string", "null"]},
        "quantidade": {"type": ["number", "null"], "description": "Quantidade por embalagem"},
        "unidade": {"type": ["string", "null"], "description": "Uma de: kg, g, L, ml, un"},
        "embalagens": {"type": "integer", "description": "Número de unidades no kit; 1 se não for kit"},
        "preco": {"type": ["number", "null"], "description": "Preço total em reais"},
        "busca": {"type": "string", "description": "Texto curto para buscar o produto em loja online"},
    },
    "required": ["produto", "marca", "quantidade", "unidade", "embalagens", "preco", "busca"],
    "additionalProperties": False,
}

_SISTEMA_ITEM = (
    "Você recebe a transcrição de uma fala em português feita em um supermercado, "
    "descrevendo um produto e o preço da prateleira. Extraia os campos pedidos. "
    "Converta números falados por extenso em dígitos (\"vinte e cinco e noventa\" = 25.90). "
    "Se não houver preço, use null. O campo busca deve conter produto, marca e tamanho, "
    "por exemplo \"arroz camil tipo 1 5kg\"."
)


class IA:
    def __init__(self, api_key: str):
        self.ativa = bool(api_key)
        self._cliente = anthropic.AsyncAnthropic(api_key=api_key) if api_key else None

    async def _json(self, sistema: str, conteudo: str, esquema: dict) -> dict | None:
        if not self._cliente:
            return None
        try:
            resp = await self._cliente.beta.messages.create(
                model=MODELO,
                max_tokens=4000,
                system=sistema,
                messages=[{"role": "user", "content": conteudo}],
                output_config={"effort": "low", "format": {"type": "json_schema", "schema": esquema}},
                betas=["server-side-fallback-2026-07-01"],
                fallbacks="default",
            )
        except anthropic.APIConnectionError:
            log.warning("IA: sem conexão com a API")
            return None
        except anthropic.APIStatusError as exc:
            log.warning("IA: erro %s: %s", exc.status_code, exc.message)
            return None
        if resp.stop_reason in ("refusal", "max_tokens"):
            log.warning("IA: resposta interrompida (%s)", resp.stop_reason)
            return None
        texto = "".join(b.text for b in resp.content if b.type == "text")
        try:
            return json.loads(texto)
        except json.JSONDecodeError:
            log.warning("IA: JSON inválido")
            return None

    async def interpretar(self, fala: str) -> dict | None:
        return await self._json(_SISTEMA_ITEM, fala, _ESQUEMA_ITEM)

    async def ordenar_equivalentes(self, procurado: str, titulos: list[str]) -> list[int] | None:
        """Devolve os índices dos títulos do mais ao menos equivalente (descarta os diferentes)."""
        if not titulos:
            return None
        lista = "\n".join(f"{i}: {t}" for i, t in enumerate(titulos))
        esquema = {
            "type": "object",
            "properties": {"indices": {"type": "array", "items": {"type": "integer"}}},
            "required": ["indices"],
            "additionalProperties": False,
        }
        sistema = (
            "Você compara produtos de supermercado. Dado o produto procurado e uma lista "
            "de anúncios numerados, devolva os índices dos anúncios que são o mesmo produto "
            "ou um equivalente direto (mesma categoria e marca, se a marca foi dita), do mais "
            "parecido ao menos parecido. Tamanhos e kits diferentes são aceitáveis, pois o app "
            "compara pelo preço unitário. Omita acessórios e produtos de outra categoria."
        )
        dados = await self._json(sistema, f"Procurado: {procurado}\n\nAnúncios:\n{lista}", esquema)
        if not dados:
            return None
        return [i for i in dados.get("indices", []) if isinstance(i, int) and 0 <= i < len(titulos)]
