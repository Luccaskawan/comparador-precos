# Comparador de Preços

App para iPhone (PWA) que compara o preço da prateleira do mercado físico com **Mercado Livre** e **Amazon Brasil**.
Você fala o produto e o preço, o app calcula o **preço unitário** (R$/kg, R$/L, R$/un), busca no Mercado Livre,
ajuda a anotar o preço da Amazon e separa tudo em **três carrinhos**. Os preços ficam no **histórico**.

## Como funciona

| Tela | O que faz |
|---|---|
| 🎤 **Registrar** | Toque no microfone (ou use o 🎤 do teclado) e diga: *“arroz Camil 5 quilos 25,90”*. Confira os campos e salve. Funciona sem internet. |
| **Item** | Mostra Mercado × Mercado Livre × Amazon pelo preço unitário, destacando o mais barato. Toque no anúncio do ML equivalente; abra a busca da Amazon, anote o preço e (opcional) cole o link. Mande o item para um dos 3 carrinhos. |
| 🛒 **Carrinhos** | Itens por loja, quantidade (+/−) e totais. **Fechamento**: total a pagar no caixa, botão que coloca todos os itens no carrinho da Amazon e links para cada anúncio do ML. |
| 📈 **Histórico** | Todos os preços já anotados, agrupados por produto, com mínimo, máximo, variação e gráfico. |
| ⚙️ **Ajustes** | PIN do servidor, conectar a conta do Mercado Livre, backup (exportar/importar). |

**Sem sinal no mercado?** O item é salvo no aparelho e a busca no Mercado Livre acontece sozinha quando a internet voltar.

**Onde ficam os dados:** os registros ficam só no iPhone (IndexedDB). Faça backup em Ajustes de vez em quando.
O servidor guarda apenas as credenciais (client secret do ML e a chave da IA). O token do ML vai criptografado
para o celular, que só consegue reenviá-lo, não lê-lo.

## Colocar no ar (uma vez)

O iPhone precisa acessar o app por **HTTPS**. O jeito mais simples e gratuito é o [Render](https://render.com):

1. **Crie o app no Mercado Livre** em <https://developers.mercadolivre.com.br> → *Criar aplicação*.
   Anote `Client ID` e `Client Secret`. A URL de redirecionamento você preenche no passo 4.
2. No Render: **New → Blueprint** → conecte o GitHub e escolha este repositório. Ele lê o `render.yaml`.
3. Preencha as variáveis que ele pedir:
   - `APP_PIN`: um PIN qualquer (ex.: 4 a 8 dígitos). Protege o servidor de outras pessoas.
   - `ML_CLIENT_ID` e `ML_CLIENT_SECRET`: do passo 1.
   - `ML_REDIRECT_URI`: `https://<nome-do-app>.onrender.com/api/ml/callback`
   - `ANTHROPIC_API_KEY` (opcional): ativa a IA para entender falas difíceis e filtrar anúncios. Sem ela o app usa regras locais.
   - `SECRET_KEY` é gerada automaticamente.
4. Volte ao app do Mercado Livre e cadastre a mesma `ML_REDIRECT_URI` em *URLs de redirecionamento*.

> O plano gratuito do Render “dorme” após 15 min sem uso; o primeiro acesso depois disso leva cerca de 1 minuto.
> Os itens registrados nesse tempo ficam na fila e são comparados assim que o servidor responde.

## Instalar no iPhone 13

1. Abra `https://<nome-do-app>.onrender.com` no **Safari**.
2. Toque em **Compartilhar** (□↑) → **Adicionar à Tela de Início**.
3. Abra pelo ícone **Preços**, vá em **Ajustes**, digite o **PIN** e toque em **Conectar minha conta** do Mercado Livre.
   Autorize e volte para o app: ele detecta a conexão sozinho.

**Voz:** se o botão de microfone não estiver disponível no modo instalado, toque na caixa de texto e use o 🎤 do teclado
do iPhone. O ditado do iOS funciona sempre e o app entende o texto do mesmo jeito.

**Amazon:** o botão abre a busca no app da Amazon (se instalado) já com seu Prime e CEP. Para o carrinho automático,
no app da Amazon toque em *Compartilhar → Copiar link* e cole no campo “Link do produto”.

## Desenvolvimento

```bash
cd backend && python -m venv .venv && source .venv/bin/activate && pip install -r requirements-dev.txt
```

```bash
cp .env.example .env   # preencha
```

```bash
uvicorn app.main:app --reload   # abre em http://localhost:8000
```

Testes:

```bash
cd backend && python -m pytest
```

```bash
npm test   # interpretador de fala do frontend (Node 20+)
```

## Estrutura

```
backend/app/main.py           API (FastAPI) + serve o PWA
backend/app/mercadolivre.py   OAuth, sessão criptografada, busca (com plano B pelo catálogo) e ranking
backend/app/unidades.py       detecção de tamanho/kit em títulos e preço unitário
backend/app/ia.py             Claude (opcional): interpretar a fala e filtrar anúncios equivalentes
backend/scripts/              prova de conceito do Mercado Livre pelo terminal
frontend/index.html, css/     interface
frontend/js/fala.js           interpretador de fala offline + preço unitário
frontend/js/app.js            telas, carrinhos, histórico, fila offline
frontend/js/db.js, api.js     IndexedDB e chamadas ao servidor
frontend/sw.js                cache para abrir sem internet
Dockerfile, render.yaml       hospedagem
```

## Limitações conhecidas

- **Mercado Livre**: a API de busca foi restringida em 2025. Se `/sites/MLB/search` recusar o token do seu app,
  o servidor usa automaticamente a busca no catálogo (`/products/search`), que cobre a maioria dos produtos de mercado.
- **Amazon**: não há API gratuita de preços para uso pessoal, então o preço é anotado por você (modo semiautomático).
  O link de carrinho com vários itens (`/gp/aws/cart/add.html`) pode pedir confirmação na Amazon.
- Descontos por conta (Prime, Meli+, cupons, Pix, frete exato) só aparecem ao abrir cada link.
