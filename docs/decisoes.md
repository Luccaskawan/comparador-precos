# Decisões

- **Backend em Python/FastAPI**, servindo também o PWA (um único endereço HTTPS).
- **Dados no celular (IndexedDB)**, não no servidor: hospedagem gratuita apaga o disco ao reiniciar, e o app
  precisa funcionar offline no mercado. Backup por exportação JSON.
- **Sessão do ML criptografada no celular** (Fernet com `SECRET_KEY`): o servidor não precisa de banco e o
  client secret nunca sai dele. A sessão é renovada com o refresh token de forma transparente.
- **Pareamento do login**: no iOS, o app instalado e o Safari não compartilham armazenamento. O app gera um
  código aleatório, o retorno do OAuth guarda a sessão em memória sob esse código por 10 min e o app a busca.
- **Busca no ML com plano B**: `/sites/MLB/search`; se der 401/403, `/products/search` + vencedor de cada produto.
- **Interpretação da fala offline por regras** (`frontend/js/fala.js`); a IA (Claude) é um refinamento opcional.
- **PIN do app** para que outras pessoas não usem o servidor público (e a chave da IA).
- **Amazon semiautomática**: busca aberta no app da Amazon; o usuário anota o preço; link → ASIN para o
  carrinho multi-item. Links curtos (a.co, amzn.to) são resolvidos no servidor lendo só o redirecionamento.
