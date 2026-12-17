# Mano SISREG — Extensão Mínima de Teste (v0.2.0)

Extensão de teste controlado para confirmar compatibilidade e escrita no campo **Observação** no Chrome/Edge da unidade antes da Fase 1.

## Como instalar ou atualizar

1. Se já instalou a v0.1 neste PC, abra `chrome://extensions` (ou `edge://extensions`) e clique no ícone **`🔄` (Recarregar)** no card **Mano SISREG — Teste**.
2. Em um computador novo (ex.: computador da unidade):
   - Abra `chrome://extensions` (ou `edge://extensions`), ligue **Modo do desenvolvedor**, clique em **Carregar sem compactação** e escolha a pasta `C:\Users\ednac\FILA\extension\mano-sisreg-teste`.

## Como fazer o teste seguro do campo Observação

1. Entre em `https://sisregiii.saude.gov.br/` com seu login normal.
2. Avance até a **tela final do formulário de solicitação** (onde aparece a caixa grande de **Observação** e o botão Enviar — **não clique em Enviar**).
3. Clique no ícone de **Extensões (quebra-cabeça)** lá em cima → **Mano SISREG — Teste v0.2**.
4. Clique em **✍️ Escrever "TESTE" em Observação**.
5. Confira na tela do SISREG se a palavra **TESTE** apareceu destacada com borda verde dentro da caixa **Observação**, sem clicar em nenhum botão.
6. Feche a tela do SISREG **sem enviar**.
