# Comparador de Preços

App para celular que compara o preço da prateleira do mercado físico com **Mercado Livre** e **Amazon Brasil**,
registrando os produtos por voz e separando as compras em três carrinhos.

Veja [`CLAUDE.md`](CLAUDE.md) para objetivos, decisões de viabilidade e ordem de implementação.

## Estrutura

```
backend/    API (Python + FastAPI): OAuth do Mercado Livre, buscas, parsing com LLM, SQLite
  app/      código da API
  scripts/  provas de conceito e utilitários
frontend/   PWA instalável no celular (voz, carrinhos, histórico)
docs/       anotações e decisões
```

## Primeiros passos (etapa 1: prova de conceito do Mercado Livre)

1. Crie um app em <https://developers.mercadolivre.com.br> e anote `client_id` e `client_secret`.
   Cadastre a URL de redirecionamento (ex.: `https://localhost:8000/callback`, o ML exige HTTPS).
2. Copie `backend/.env.example` para `backend/.env` e preencha.
3. Instale as dependências e rode o script:

```bash
cd backend && python -m venv .venv && source .venv/bin/activate && pip install -r requirements.txt
```

```bash
python scripts/poc_mercadolivre.py "arroz camil 5kg"
```

O script mostra a URL de autorização, você cola o `code` devolvido no redirecionamento,
e ele salva o token em `backend/.tokens.json` (ignorado pelo git) e faz a busca.
