"""Detecção de quantidade/unidade em títulos e cálculo de preço unitário.

Unidades base: "kg", "L" e "un". Gramas e mililitros são convertidos.
"Kit 6", "pack com 12", "6 unidades" viram multiplicador de embalagem.
"""
from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass

_NUM = r"(\d+(?:[.,]\d+)?)"

# unidade escrita -> (unidade base, fator para a base)
_UNIDADES = {
    "kg": ("kg", 1.0), "kgs": ("kg", 1.0), "quilo": ("kg", 1.0), "quilos": ("kg", 1.0),
    "kilo": ("kg", 1.0), "kilos": ("kg", 1.0), "quilograma": ("kg", 1.0), "quilogramas": ("kg", 1.0),
    "g": ("kg", 0.001), "gr": ("kg", 0.001), "grs": ("kg", 0.001), "grama": ("kg", 0.001),
    "gramas": ("kg", 0.001), "mg": ("kg", 0.000001),
    "l": ("L", 1.0), "lt": ("L", 1.0), "lts": ("L", 1.0), "litro": ("L", 1.0), "litros": ("L", 1.0),
    "ml": ("L", 0.001), "mililitro": ("L", 0.001), "mililitros": ("L", 0.001),
}

_ALT_UNIDADES = "|".join(sorted(_UNIDADES, key=len, reverse=True))
_RE_MEDIDA = re.compile(_NUM + r"\s*(" + _ALT_UNIDADES + r")\b")
_RE_KIT = re.compile(
    r"\b(?:kit|pack|pacote|caixa|cx|fardo|combo|leve)\s*(?:com|c/|de)?\s*(\d+)\b(?![.,]\d|\s*(?:" + _ALT_UNIDADES + r")\b)"
    r"|\b(\d+)\s*(?:x)\s*(?=\d)"  # "6x 1L" / "6 x 200ml"
    r"|\b(\d+)\s*(?:unidades|unidade|unid|un|und|uns|latas|lata|garrafas|garrafa|rolos|rolo|"
    r"pacotes|saches|sachês|caixas|potes|pote|frascos|frasco|itens|peças|pecas)\b"
)


def normalizar(texto: str) -> str:
    """Minúsculas, sem acentos, espaços simples."""
    sem_acento = unicodedata.normalize("NFKD", texto).encode("ascii", "ignore").decode()
    return re.sub(r"\s+", " ", sem_acento.lower()).strip()


def _num(valor: str) -> float:
    return float(valor.replace(",", "."))


@dataclass
class Medida:
    quantidade: float  # na unidade base, por embalagem
    unidade: str  # "kg", "L" ou "un"
    embalagens: int = 1

    @property
    def total(self) -> float:
        return self.quantidade * self.embalagens


def medida_do_texto(texto: str) -> Medida | None:
    """Extrai a medida de um título como "Kit 6 Leite Integral 1L"."""
    t = normalizar(texto).replace("c/", "c/ ")
    medida = _RE_MEDIDA.search(t)
    kit = _RE_KIT.search(t)
    embalagens = 1
    if kit:
        embalagens = int(next(g for g in kit.groups() if g))
        if embalagens <= 0 or embalagens > 500:
            embalagens = 1
    if medida:
        base, fator = _UNIDADES[medida.group(2)]
        return Medida(_num(medida.group(1)) * fator, base, embalagens)
    if kit:
        return Medida(1.0, "un", embalagens)
    return None


def preco_unitario(preco: float, medida: Medida | None) -> float | None:
    if not medida or medida.total <= 0 or preco <= 0:
        return None
    return round(preco / medida.total, 4)


def rotulo_unitario(unidade: str) -> str:
    return {"kg": "R$/kg", "L": "R$/L", "un": "R$/un"}.get(unidade, "R$/un")
