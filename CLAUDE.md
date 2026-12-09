# Aliber Autopesagem

Quiosque de autopesagem self-service da Aliber Informática / Sistemas para clientes do PDV+ (que a Aliber
chama de "Aliber Sistema"). O cliente pesa o prato e/ou bipa bebidas e a comanda; um ROBÔ lança na tela
"Comandas" do PDV+. Electron + Node puro (ESM); telas em `panel/` são HTML/CSS/JS sem build. O dono do projeto
não programa: explique em português simples, com passo a passo, e entregue sempre o resultado pronto.

## Regra do fornecedor do PDV+ (não negociável)
- NUNCA gravar no banco do PDV+ (navi_db.db, SQLite, PDV+ é Flutter). Leitura só de uma CÓPIA (core/pdv.js).
- Todo lançamento passa pela TELA do PDV+ (robô), para preservar logs/auditoria e o suporte do fornecedor.
- A vinculação nativa de pesagem do PDV+ (tabelas pesagem_automatica_*, config_pesagem_automatica) NÃO pode
  ser usada (decisão do dono, 12/2026). Fica como plano B.
- O "Pesagem Automática" do fornecedor (Delphi, Inno Setup) não permite bipar bebida depois do prato: é o motivo
  deste projeto.

## Fluxo (core/fluxo.js) — a comanda SEMPRE fecha o pedido
- prato > comanda; prato > bebidas > comanda; bebida > comanda (tela inicial aceita bebida).
- Eventos: colocar prato, retirar prato, bipar comanda, bipar bebida, inatividade (`fluxo.inatividadeS`).
- Comanda bipada antes de tudo: recusa. Comanda com o prato ainda na balança: guarda e conclui ao retirar.
- Inatividade sem comanda: prato vira PENDENTE (painel, atendente informa a comanda); bebida solta é descartada.
- Prato novo com o anterior esperando comanda: bloqueia ("Bipe a comanda do prato anterior").
- Código só números com até `comandaMaxDigitos` (4) = comanda; o resto = produto (código de barras ou código).
  Bebida precisa de código de barras cadastrado no PDV+ (prod_cod_barras) — no Galpão estava vazio.
- Sem impressora. Cliente do piloto: leitor de código de barras; tela de PC comum; PDV+ instalado no mesmo PC.

## Onde fica cada coisa
- `core/balanca.js` + `core/ps/balanca.ps1` cópia do Aliber PDV (Toledo Prix 3 Plus, serial, protocolo auto,
  9600 8N1, contínuo "L"); cliente piloto usa placa serial PCIe (vira COM normal).
- `core/prato.js` estabilidade e trava "até o prato sair" (do src/pesagem.js do Aliber PDV, sem vendas).
- `core/fila.js` fila em disco (%APPDATA%\Aliber Autopesagem\fila.json, gravação atômica + .anterior).
  aguardando > lancando > conferido | erro (nadaLancado, repete sozinho até 3x a cada 30 s) | duvida (só atendente).
  Reabriu com "lancando" = duvida. Pendente = prato sem comanda.
- `core/robo.js` lê a comanda no banco ANTES (em_fechamento = espera), chama o executor, confere DEPOIS que os
  itens novos certos (código + qtd, kg com 3 casas) apareceram. Falha no meio ou banco não confirmou = dúvida +
  robô pausa. Executores: `simulacao` e `pdv` (core/telapdv.js).
- `core/pdv.js` catálogo (produtos por código e código de barras, comandas de comanda_config) e
  `itensDaComanda` (venda_atendimento > comanda_config, venda aberta).
- `core/leitor.js` leitor serial (COM virtual, recomendado: não "digita" durante o robô); modo teclado é lido
  em `panel/quiosque.html` (teclas < 60 ms + Enter). Ctrl+Shift+P no quiosque abre o painel.
- `core/servico.js` liga tudo; catálogo relido a cada 2 min e quando aparece código de produto desconhecido.
- `app/main.js` quiosque (tela cheia, sempre por cima, FORA das capturas de tela: no computer use não aparece) +
  painel (bandeja / Ctrl+Shift+P, abre ACIMA do quiosque); Ctrl+Shift+M minimiza o quiosque (técnico); `panel/painel.*` pedidos, pendentes,
  histórico, teste (simula código e peso), técnico (senha: configurações e versão).

## Robô na tela do PDV+ (0.2.0: `core/telapdv.js` + `core/ps/robo.ps1`)
- Receita vista no PDV+ 20.4.0 (09/12/2026, computador do dono): Comandas > [Identificador]+Enter abre
  ("Comanda não encontrada" se não existe) > categoria "Todos" (a busca só procura na categoria marcada) > lupa >
  produto + Enter (UN entra direto e a busca fecha; KG abre teclado "Quantidade": apagar + teclas dos gramas
  "452" = 0,452 + Enter; a busca continua aberta) > CTRL+S salva e volta para a lista SEM aviso. Sair sem salvar:
  seta voltar > "Descartar e sair". Comanda aberta mostra "Aberta" e os itens salvos em cinza.
- Código de 13 dígitos começando com 2 = etiqueta de balança no PDV+ ("Balança etiquetadora não habilitada"): o
  robô busca pelo NOME nesse caso (`termoBusca`). ALMOÇO do dono tem 2000000000017.
- No diálogo de quantidade, dígitos precisam ser teclas virtuais (VK), não unicode; texto da busca vai em unicode.
- `robo.ps1`: PowerShell 5.1 servidor JSON por linha (janela, frente, ocr, clicar, teclas, texto), DPI-aware,
  OCR do Windows (Windows.Media.Ocr) com foto 2x; posições relativas ao título "Comanda N" (seta = título.x-45,
  lupa = seta.x, título.cy+47, escala do DPI). Antes do CTRL+S qualquer surpresa = descarta e nadaLancado.
- `testes/pdvfalso.js` imita a tela (posições reais) para testar a receita no Linux.
- DIAGNÓSTICO (0.2.3): cada lançamento grava uma TRILHA (passos, telas reconhecidas, textos do OCR) e, na falha,
  uma FOTO da janela do PDV+ (`foto` no robo.ps1) em %APPDATA%\Aliber Autopesagem\diagnostico (40 últimas); vão no
  pedido (`diagnostico`) e no registro (`robo-falhou`). Painel > Teste: "Diagnóstico do robô" (só olha: frente + OCR +
  foto, mostra a tela reconhecida) e "Gerar relatório para o suporte" (`core/relatorio.js` → .zip na Área de
  Trabalho com relatorio.txt, fila.json, config.json, registros e fotos). Pedido "aguardando" mostra `ultimoErro`
  e a tentativa; cartão Robô mostra "esperando o quiosque ficar livre" (`esperandoQuiosque`).
- 0.2.4 (relatório do dono 09/12): depois do robô o Windows deixava o FOCO no PDV+ e as bipadas (leitor em modo
  teclado) iam para o PDV+ → pratos viravam pendentes. Agora `focarQuiosque` (main.js) devolve o foco após o robô e
  a cada 2 s (vigia), usando o ajudante (`focar` hwnd, truque do Alt) se o Electron não conseguir. OCR do título
  aceita letra no lugar de dígito (`digitosOcr`: G=6, O=0, l=1...), mas "COMANDAS" não vira comanda 5. Antes do
  Enter o robô confere que o número apareceu no campo Identificador. Erro genérico antes do CTRL+S = descarta +
  nadaLancado. "Minimizada" = restaura e lê de novo. Painel mostra o MOTIVO da espera (`motivoOcupado`) e botão
  "Lançar agora" (ignora a espera só para aquele pedido); espera > 60 s vai para o registro (`robo-esperando`).
- 0.2.5 (relatório 2, PC de teste com tela 1600 px): o texto chegava no PDV+ mas o CLIQUE do robô não (campo
  Identificador vazio na foto) → clique agora por MENSAGEM na janela FLUTTERVIEW (PostMessage WM_LBUTTONDOWN/UP,
  `clicar` modo "msg", não passa pelo quiosque nem move o mouse); "real" (SendInput) fica de reserva e o robô
  aprende qual funciona (`modoClique`) ao digitar a comanda. Avisos "Ops!" do PDV+ NÃO fecham no Enter: clicar OK
  (`fecharAviso`). PDV+ encontrado em comanda/aviso/quantidade (ex.: bipada "008" do cartão caiu no PDV+ e abriu a
  comanda 8) = descarta sem salvar e segue (`robo-recuperou`). Opção Técnico > "Durante o lançamento": vidro ou
  esconder o quiosque (`robo.quiosqueDurante`). Cartões de comanda do piloto têm código "008" (3 dígitos).
- Comanda 1 do PC do dono ficou com itens de teste (ALMOÇO 0,452 + FANTA 2L): o dono cancela.
- UMA TELA SÓ, sem hardware (pedido do dono): MODO VIDRO (app/main.js `vidro`). Quiosque sempre por cima,
  em tela cheia, `setContentProtection` (fora das capturas: o OCR enxerga o PDV+ por baixo). Durante o
  lançamento (`executor.usaTela`): `setIgnoreMouseEvents(true)` + `setFocusable(false)` (mouse/teclado do robô
  chegam no PDV+), tela "Aguarde um instante…"; depois devolve o foco ao quiosque. Mesma técnica da faixa do
  Faturador. O robô de tela só começa com o quiosque livre (`Servico.quiosqueLivre`: início/concluído, balança
  vazia, 3 s sem evento) para nenhuma bipada (modo teclado) cair no PDV+.
- Alternativas se o vidro falhar no PC: mensagens direto na janela do PDV+ (PostMessage/UI Automation, sem
  foco) ou driver de monitor virtual (software gratuito). Sessão RDP em loopback: não (licença do Windows).

## Testes
- `node testes/rodar.js` (fluxo, fila, robô, balança, leitor; banco real se o backup estiver na máquina).
- `S=/tmp/fotos DADOS=/tmp/dados NODE_PATH=/opt/npm-tools/node_modules xvfb-run -a node testes/electron.cjs`
  abre o app com balança simulada e tira fotos (precisa de config.json em DADOS com pastaPdv e produtoKg).

## Versões (troca pela senha técnica, sem electron-updater)
- Repositório público `marketingaliber/aliber-autopesagem` (código + instaladores nas releases). Sem aviso de
  versão nova: o técnico troca em Painel > Técnico (senha do Aliber Print, hash em core/marca.json).
- Desde a 0.2.1 a troca é NOSSA (app/main.js `atualizacao`): baixa `AliberAutopesagem-Instalador.exe` da release
  vX.Y.Z (net.fetch, confere o tamanho), roda com `/S` e fecha; o instalador NSIS (`ferramentas/instalador.nsi`,
  %LOCALAPPDATA%\Programs, sem admin) mata o processo, instala e, em modo silencioso, abre o programa de novo.
  Motivo: o wine quebrou no ambiente (free(): invalid pointer mesmo com TMPDIR) e o electron-builder precisa dele
  para o NSIS. O electron-builder só é usado para gerar `instalador/win-unpacked` (falha no fim, tudo bem).
- Gerar versão: aumentar version; `npx electron-builder --win nsis --x64 --publish never` (gera win-unpacked; o
  erro do wine no fim é esperado) OU copiar app/core/panel/package.json para win-unpacked/resources/app; depois
  `NSISDIR=$N $N/linux/makensis -DVERSAO=X.Y.Z -DORIGEM=instalador/win-unpacked ferramentas/instalador.nsi`
  (N = ~/.cache/electron-builder/nsis-3.0.4.1/*). Ícone do .exe fica o padrão do Electron (rcedit precisa de wine).
- Publicar: ramo `versao-X.Y.Z` só com `AliberAutopesagem-Instalador.exe` (renomeado) e `NOTAS.md`; disparar
  `gh api -X POST repos/marketingaliber/aliber-autopesagem/actions/workflows/publicar.yml/dispatches -f ref=main -f 'inputs[versao]=X.Y.Z'`
  ou o dono clica em Actions > Publicar versão. O workflow cria a release e apaga o ramo.
- Nunca subir dados de clientes (bancos .db, fila.json).
