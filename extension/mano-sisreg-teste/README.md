# Extensão Mano SISREG III (USF Chico Mendes · v1.0.0)

Extensão Manifest V3 para preenchimento assistido e visível no **SISREG III** (`https://sisregiii.saude.gov.br/`), conectada exclusivamente à área sigilosa `/admin/mano`.

## Garantias de segurança e privacidade
- **Custo zero** e **zero IA externa**.
- **Sem senha:** utiliza apenas a sua sessão já aberta no SISREG III e nunca preenche a tela de login.
- **Memória temporária (RAM):** guarda os dados apenas em `chrome.storage.session` (expira em 30 minutos ou ao fechar o navegador/concluir).
- **Sem envio automático:** nunca clica em Pesquisar, Confirmar, Solicitar nem Enviar.

## Como atualizar no Google Chrome
1. Abra `chrome://extensions`.
2. No cartão **Mano SISREG**, clique no ícone **🔄 Recarregar** (ou ative *Modo do desenvolvedor* → *Carregar sem compactação* e aponte para `extension/mano-sisreg-teste/`).
3. Confira se a versão mudou para **1.0.0**.

## Fluxo de uso diário
1. No sistema de filas, entre como **Admin** e abra **`/admin/mano`**.
2. Selecione o paciente, confira a imagem/PDF ao lado e revise os campos.
3. Clique em **`🚀 Enviar para Extensão SISREG`**.
4. Na aba do **SISREG III**, clique no ícone da extensão e depois em **`✍️ Preencher esta tela do SISREG`** nas telas:
   - **Busca do Paciente (`/cgi-bin/cadweb50`)**: preenche `nu_cns` (ou nome/mãe/nascimento se não houver CNS).
   - **Solicitação Passo 1 (`/cgi-bin/marcar`)**: preenche `ret`, `cid10` e `nomeprofsol`.
   - **Formulário Final (`/cgi-bin/marcar`)**: preenche `dt_desejada`, `carater`, `crm` e `observacao`.
5. Confira na tela do SISREG e clique manualmente em **Enviar**. Depois cole o **Código da Solicitação** no Mano para concluir.
