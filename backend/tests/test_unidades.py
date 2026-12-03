import pytest

from app.unidades import medida_do_texto, preco_unitario


@pytest.mark.parametrize("titulo,qtd,unidade,emb", [
    ("Arroz Camil Tipo 1 5kg", 5, "kg", 1),
    ("Arroz Branco Tipo 1 Pacote 5 Kg", 5, "kg", 1),
    ("Kit 6 Leite Integral Italac 1L", 1, "L", 6),
    ("Cerveja Pack 12 Latas 350ml", 0.35, "L", 12),
    ("Café Pilão 500g", 0.5, "kg", 1),
    ("Refrigerante 6 x 2 litros", 2, "L", 6),
    ("Papel Higiênico 12 rolos", 1, "un", 12),
    ("Azeite Gallo 500 ml", 0.5, "L", 1),
    ("Detergente Ypê 500ml Caixa com 24 unidades", 0.5, "L", 24),
    ("Óleo de Soja 900 ML", 0.9, "L", 1),
    ("Feijão Kicaldo 1,5kg", 1.5, "kg", 1),
])
def test_medida(titulo, qtd, unidade, emb):
    m = medida_do_texto(titulo)
    assert m is not None
    assert m.quantidade == pytest.approx(qtd)
    assert m.unidade == unidade
    assert m.embalagens == emb


def test_sem_medida():
    assert medida_do_texto("Sabonete Dove") is None


def test_preco_unitario_kit():
    m = medida_do_texto("Kit 6 Leite 1L")
    assert preco_unitario(30.0, m) == pytest.approx(5.0)
    assert preco_unitario(30.0, None) is None
