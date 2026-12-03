# Comparador de Preços — Mercado Físico x Amazon x Mercado Livre

## Objetivo
App para usar no celular durante compras em supermercado físico:
1. Registrar produto + preço da prateleira **por voz**.
2. Comparar na hora com **Mercado Livre** e **Amazon Brasil** (preço do dia, frete grátis / Full / Prime, link direto).
3. Mandar cada item para um de **3 carrinhos**: Mercado Físico, Amazon, Mercado Livre.
4. **Fechamento**: total do mercado físico + links para concluir as compras online.
5. **Histórico** de todos os preços anotados, para acompanhar a variação.

## Decisões de viabilidade (já pesquisadas)
- **Não** usar busca web de IA para preços: retorna preço em cache, defasado.
- **Mercado Livre**: API oficial. Criar app em developers.mercadolivre.com.br, OAuth com a conta do usuário,
  `GET https://api.mercadolibre.com/sites/MLB/search?q=...` com `Authorization: Bearer <token>`.
  Campos úteis: `price`, `original_price`, `shipping.free_shipping`, `shipping.logistic_type` ("fulfillment" = Full), `permalink`.
  ML proíbe web crawling, usar só a API. **Risco**: permissões foram restringidas em 2025; validar primeiro.
- **Amazon**: PA-API 5 aposentada em 15/05/2026; sucessora Creators API (OAuth 2.0) exige conta de afiliado
  com 10 vendas qualificadas em 30 dias. Para uso pessoal: **modo semiautomático** (app abre a busca da Amazon
  no navegador/app logado do celular e o usuário confirma o preço com um toque). Alternativa paga: Keepa API.
  Testar link de carrinho multi-item: `https://www.amazon.com.br/gp/aws/cart/add.html?ASIN.1=...&Quantity.1=1`.
- **Descontos por conta/CEP** (Prime, Programe e Poupe, Meli+, cupons, Pix, frete exato): nenhuma API entrega.
  Mostrar preço base + selos; a confirmação final é ao abrir o link.
- **Carrinhos** são listas internas do app (não existe API de carrinho para comprador no ML).

## Requisitos importantes
- **Comparar por preço unitário** (R$/kg, R$/L, R$/un), detectando kits ("kit 6 un") e pesos diferentes.
- Usuário confirma o produto equivalente com um toque (lista com 3 a 5 candidatos por loja).
- Funcionar com sinal fraco: registrar offline e comparar em segundo plano quando houver rede.
- Credenciais (client secret do ML, chave da IA) **só no servidor**, nunca no app do celular.

## Arquitetura proposta
- Frontend: PWA (instalável no celular) com reconhecimento de voz do navegador/celular.
  (Alternativa: .NET MAUI, já que o usuário trabalha com C#/.NET/WPF.)
- Backend: API pequena (Python FastAPI ou ASP.NET Core) que faz OAuth do ML, buscas e parsing com LLM.
- LLM: transformar a fala em `{produto, marca, quantidade, unidade, preco}` e ranquear candidatos equivalentes.
- Banco: SQLite no início (tabelas: produtos, registros_preco, ofertas_online, carrinhos, visitas).

## Ordem de implementação
1. **Prova de conceito ML**: script que autentica via OAuth e busca "arroz camil 5kg" no MLB. Confirmar que responde.
2. Voz → parsing LLM → salvar no histórico.
3. Comparação ML integrada + cálculo de preço unitário + escolha do candidato.
4. Amazon semiautomático (abrir busca, digitar/confirmar preço).
5. Três carrinhos + tela de fechamento com links.
6. Tela de histórico/variação de preços.

## Estado atual (dez/2026)
Etapas 1 a 6 implementadas (ver README). Pendências que dependem do usuário:
- Validar a busca real no ML com as credenciais dele (não testável no ambiente de desenvolvimento).
- Testar o link de carrinho multi-item da Amazon no iPhone.
Decisões de implementação em `docs/decisoes.md` (dados no celular via IndexedDB, sessão do ML criptografada
no celular, pareamento do login no iOS, plano B pelo catálogo do ML).

## Convenções
- Responder e comentar em português.
