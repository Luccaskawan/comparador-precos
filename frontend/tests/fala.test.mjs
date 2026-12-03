import { test } from 'node:test';
import assert from 'node:assert/strict';
import { interpretarFala, precoUnitario, asinDoLink, textoBusca } from '../js/fala.js';

const casos = [
  ['arroz camil 5 quilos 25,90', { produto: 'arroz camil', quantidade: 5, unidade: 'kg', preco: 25.9 }],
  ['Arroz Camil 5kg R$ 25,90', { produto: 'arroz camil', quantidade: 5, unidade: 'kg', preco: 25.9 }],
  ['feijão carioca kicaldo 1 kg custa 8 reais e 49 centavos', { produto: 'feijao carioca kicaldo', quantidade: 1, unidade: 'kg', preco: 8.49 }],
  ['leite integral italac 1 litro 4,99', { produto: 'leite integral italac', quantidade: 1, unidade: 'L', preco: 4.99 }],
  ['kit 6 leite ninho 1 litro 39,90', { produto: 'leite ninho', quantidade: 1, unidade: 'L', embalagens: 6, preco: 39.9 }],
  ['café pilão 500 gramas vinte e cinco e noventa', { produto: 'cafe pilao', quantidade: 500, unidade: 'g', preco: 25.9 }],
  ['papel higiênico neve 12 rolos 22,50', { produto: 'papel higienico neve', quantidade: 1, unidade: 'un', embalagens: 12, preco: 22.5 }],
  ['cerveja heineken 350ml por 5,49', { produto: 'cerveja heineken', quantidade: 350, unidade: 'ml', preco: 5.49 }],
  ['azeite gallo 500 ml 32 reais', { produto: 'azeite gallo', quantidade: 500, unidade: 'ml', preco: 32 }],
  ['óleo de soja 900ml 7.99', { produto: 'oleo de soja', quantidade: 900, unidade: 'ml', preco: 7.99 }],
  ['açúcar união meio quilo 3,20', { produto: 'acucar uniao', quantidade: 0.5, unidade: 'kg', preco: 3.2 }],
  ['sabonete dove 3,99', { produto: 'sabonete dove', quantidade: null, preco: 3.99 }],
  ['arroz tipo 1 5kg 22 e 90', { produto: 'arroz tipo 1', quantidade: 5, unidade: 'kg', preco: 22.9 }],
  ['detergente ypê 500ml 2,49', { produto: 'detergente ype', quantidade: 500, unidade: 'ml', preco: 2.49 }],
  ['refrigerante coca cola 2 litros custa 10', { produto: 'refrigerante coca cola', quantidade: 2, unidade: 'L', preco: 10 }],
  ['ovos uma dúzia 12,90', { produto: 'ovos', quantidade: 1, unidade: 'un', embalagens: 12, preco: 12.9 }],
  ['picanha cento e vinte e nove e noventa o quilo', { produto: 'picanha', quantidade: 1, unidade: 'kg', preco: 129.9 }],
];

for (const [fala, esperado] of casos) {
  test(fala, () => {
    const r = interpretarFala(fala);
    for (const [k, v] of Object.entries(esperado)) assert.deepEqual(r[k], v, `${k}: ${JSON.stringify(r)}`);
  });
}

test('preço unitário com kit e conversão', () => {
  assert.equal(precoUnitario(39.9, 1, 'L', 6).valor.toFixed(2), '6.65');
  assert.equal(precoUnitario(25.9, 500, 'g').valor.toFixed(2), '51.80');
  assert.equal(precoUnitario(25.9, 500, 'g').rotulo, 'R$/kg');
  assert.equal(precoUnitario(10, null, null), null);
});

test('ASIN de links da Amazon', () => {
  assert.equal(asinDoLink('https://www.amazon.com.br/Arroz-Camil/dp/B07XJ8C8F5?ref=x'), 'B07XJ8C8F5');
  assert.equal(asinDoLink('https://www.amazon.com.br/gp/product/b07xj8c8f5/'), 'B07XJ8C8F5');
  assert.equal(asinDoLink('https://a.co/d/abc'), null);
});

test('texto de busca', () => {
  assert.equal(textoBusca({ produto: 'cafe', marca: 'pilao', quantidade: 0.5, unidade: 'kg', embalagens: 2 }), 'cafe pilao 0,5kg kit 2');
});
