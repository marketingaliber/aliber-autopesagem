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
- Faixa da balança (peso + barra de estabilização) SEMPRE na tela (0.3.7); nada de comanda na frase da pesagem.
- Modo do quiosque (0.3.8, `fluxo.modo`): restaurante (prato/bebida) ou padaria (pão/produto); frases em core/termos.js.
- Eventos: colocar prato, retirar prato, bipar comanda, bipar bebida, inatividade (`fluxo.inatividadeS`).
- Comanda bipada antes de tudo: recusa (ou mostra a situação do pedido recente dela). Comanda com o prato ainda na
  balança: conclui NA HORA e o prato fica travado até sair (0.3.0).
- Mesmo prato TIRADO E POSTO DE VOLTA antes da comanda (peso ± tolerância + 1 g, pedido dele esperando a comanda) =
  trava de novo, não pesa outra vez ("Este prato já foi pesado / Bipe a comanda") (0.3.2, comanda 16 do dono).
  Depois da comanda, prato posto de novo é prato novo (regra do dono; o teste com um prato só depende disso).
- Inatividade sem comanda: prato vira PENDENTE (painel, atendente informa a comanda); bebida solta é descartada.
- Prato novo com o anterior esperando comanda: bloqueia ("Prato anterior sem comanda / O prato de X kg é seu? Bipe
  a comanda. Não é? Aguarde"), mas só por `fluxo.bloqueioS` (8 s): depois o anterior vira PENDENTE e o novo é pesado
  (0.3.0: o próximo da fila bipava a comanda DELE e pagava o prato de quem saiu sem bipar).
- Comanda bipada fecha o pedido NA HORA, mesmo com o prato na balança (fica travado até sair). Antes esperava o prato
  sair e a bebida do próximo cliente entrava nessa comanda (0.3.0). Comanda bipada com o peso estabilizando = guardada
  ("Comanda N recebida") e o pedido fecha quando o peso registra.
- Mesmo código de novo em < `fluxo.repeticaoMs` (800 ms) = leitura dupla, ignorada (registro `bipada-repetida`).
- Comanda bipada sem nada novo e com pedido dela nos últimos `fluxo.recenteMin` (10) min = mostra a situação
  ("Comanda N já registrada ✓ / sendo lançado", "pedido recebido / um atendente vai conferir") — `Fila.ultimoDaComanda`.
- Código só números com até `comandaMaxDigitos` (4) = comanda; produto SÓ por EAN-13 válido (0.2.9; EAN-8 só com
  `fluxo.aceitarEan8`). Bebida precisa de código de barras cadastrado no PDV+ (prod_cod_barras).
- Sem impressora. Cliente do piloto: leitor de código de barras; tela de PC comum; PDV+ instalado no mesmo PC.
- DECISÃO 09/12/2026: o cliente terá DOIS COMPUTADORES. O do quiosque é dedicado: uma tela, quiosque por cima
  (modo vidro) e o PDV+ dele é só do robô. O caixa fica em OUTRO PC. Não existe e não vai existir suporte a
  dois monitores / caixa no mesmo PC (ideia descartada).

## Onde fica cada coisa
- `core/balanca.js` + `core/ps/balanca.ps1` cópia do Aliber PDV (Toledo Prix 3 Plus, serial, protocolo auto,
  9600 8N1, contínuo "L"); cliente piloto usa placa serial PCIe (vira COM normal).
- `core/prato.js` estabilidade e trava "até o prato sair" (do src/pesagem.js do Aliber PDV, sem vendas).
- `core/fila.js` fila em disco (%APPDATA%\Aliber Autopesagem\fila.json, gravação atômica + .anterior).
  aguardando > lancando > conferido | erro (nadaLancado, repete sozinho até 5x: 30 s, 30 s, 2 min, 5 min) | duvida (só atendente).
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
- 0.2.6 (09/12, PC de teste do Galpão, PDV+ 20.5.2; testada trocando os arquivos direto em
  %LOCALAPPDATA%\Programs\Aliber Autopesagem\resources\app; publicada no fim do dia 09/12):
  - PDV+ aberto pelo INSTALADOR (atualização) roda como ADMINISTRADOR (manifesto é asInvoker, herda do instalador):
    o Windows (UIPI) bloqueia clique/tecla de outro programa. Fechar e abrir pelo atalho. `robo.ps1` informa
    `elevado`/`euElevado` em `janela` e o robô para com aviso claro.
  - PDV+ 20.5.2: campo Identificador ignora texto unicode → números vão por teclas VK (`teclas`). Nesse PC nem as
    teclas do SendInput do robô chegavam (as do computer use chegavam): reserva `teclasmsg`/`textomsg`
    (PostMessage WM_KEYDOWN/WM_CHAR na FLUTTERVIEW) e salvar clicando no botão "CTRL+S - Salvar"; o robô aprende
    `modoTecla`. Trilha anota `teclado` (quem está com o foco). Ctrl+A trocado por várias teclas "back".
  - BALANÇA desse PC (balanca.log): quadro "STX 00.458 ETX" ~10x/s enquanto HÁ PESO (25 min sem parar com o prato
    parado, oscilando 0,456 ↔ 0,458); MUDA quando o prato sai (não manda zero) e ao abrir a porta vazia. Antes, um
    zero qualquer "ensinava" mandaVazio → silêncio virava "desligada ou cabo solto"; e abrir com a balança vazia
    ficava "desconectada" até pôr peso. Agora: mandaVazio só com ≥10 zeros seguidos por ≥10 s (desaprende se
    voltar igual depois de um silêncio); silêncio = vazia (o peso sai da tela em ~2,5 s); porta aberta sem
    nenhum quadro (`quadrosDesdeAbrir`) = vazia depois do limite. Estabilidade: buraco máx. entre leituras
    adaptável (`buracoMaxMs`: 600 ms numa balança de 10/s) e o tempo parado conta só até a ÚLTIMA leitura
    (antes um prato tirado antes de estabilizar era registrado depois de sair).
    NÃO FAZER (tentado e desfeito em 09/12): "manter o peso parado no silêncio" (peso ficava na tela vazia) e
    "mesmo peso voltando em 15 s = mesmo prato" (o teste com o mesmo prato nunca registrava). Dois pratos de
    peso igual são dois pratos.
    Reabrir o programa: `restaurarTrava(em, kg)` (antes Date.parse(número) = NaN e nunca restaurava): até 10 min
    depois do último prato trava até a balança esvaziar; o quiosque mostra "Retire o prato da balança / Este
    prato já foi registrado" (antes dizia "Coloque seu prato" com o prato travado em cima).
    `balanca.ps1` escreve "." a cada 2 s: se o programa fechar, o script morre e solta a COM (antes ficava vivo
    segurando a porta com a balança muda → "Balança sem comunicação" depois de reabrir, até alguém pôr peso).
    Registro bruto em %APPDATA%\Aliber Autopesagem\balanca.log (quadros, porta aberta, erros, aprendizado).
  - PDV+ FECHANDO + QUIOSQUE MINIMIZANDO logo depois do robô mexer nas janelas (09/12, 13:00 e 13:59): tirados o
    toque no Alt (keybd_event) e o SwitchToThisWindow (efeito Alt+Tab) do `Frente` (só restaura se minimizada +
    AttachThreadInput/SetForegroundWindow) e a maximização do PDV+ que tinha entrado no mesmo dia. O vigia só
    chama o ajudante para focar o quiosque 1x a cada 10 s. Se o PDV+ sumir, `Sem-Pdv` (robo.ps1) diz se ele
    FECHOU e o código de saída (0 = mandaram fechar; outro = travou) — vai na trilha/registro.
  - OCR do PDV+ 20.5.2 não lê o botão "1x" (dizia se a busca estava fechada): busca agora é "digita e confere"
    (termo tem que aparecer na linha da busca antes do Enter; 2ª tentativa clica na lupa). O cursor "|" depois
    do número da comanda saía como "1" ("8|" = "81"): tirado antes de conferir. Teclas por PostMessage: só
    WM_CHAR funciona no Flutter (dígitos/texto e o Enter do campo Identificador); backspace por mensagem e o
    Enter que escolhe o produto na busca NÃO. Por isso o "modo mensagem" é só reserva para o número da comanda e
    não fica guardado entre lançamentos; dentro da comanda sempre teclas de verdade.
  - OCR pela FOTO DA JANELA (PrintWindow PW_CLIENTONLY|PW_RENDERFULLCONTENT, bitmap 24 bits; reserva: foto da tela
    se vier toda de uma cor). Teste de 09/12: a janela do Claude (no PC de teste) estava por cima do PDV+ e a foto
    da TELA leu a barra lateral dela; um "8" qualquer foi aceito como número da comanda. Agora o número só vale
    na tela Comandas, na altura do "Buscar" (aceita o cursor lido como "1": "8|" = "81"; depois do Enter confere
    a comanda aberta). `teclas`/`texto`/clique real trazem o PDV+ de volta à frente antes (se outra janela pegou
    o foco) e só digitam com ele na frente. A trilha anota `foto: janela|tela`.
  - ATALHOS GLOBAIS (`globalShortcut`): Ctrl+Shift+P painel, Ctrl+Shift+M MODO TÉCNICO (antes só funcionavam com
    o quiosque em foco; no vidro/foco no PDV+ não chegavam). Modo técnico (`tecnico` em main.js): minimiza o
    quiosque, o robô ESPERA (`Servico.modoTecnico` no motivoOcupado), sem vigia de foco, o vidro não traz o
    quiosque de volta; volta com Ctrl+Shift+M, bandeja ou painel; sozinho em 30 min. O robô também espera com
    o atendente mexendo no painel (`painelEmUso`: focado + clique/tecla < 15 s, pings `painel:atividade`).
    No vidro o painel não some mais: fica fora das fotos (`setContentProtection`) e deixa o clique passar;
    vidro se desliga sozinho depois de 90 s (trava). Painel: "Descartar todas as pendências" e "Descartar
    todos os erros / conferir" (`Fila.descartarTodos`, nunca aguardando/lançando) e "Descartar" no aguardando.
  - PDV+ 20.5.2: o diálogo de QUANTIDADE tem teclado na tela (1-9, 00, 0, ⌫, CANCELAR, CONFIRMAR) e IGNORA os
    números do teclado do computador (o "apagar" funciona). O robô clica nos botões (`botoesQuantidade`: relativos
    ao rótulo "Quantidade", colunas -109/0/+108, linhas +99/+167/+235/+303, × escala) e no CONFIRMAR.
  - INICIAR DO WINDOWS abrindo durante o lançamento (09/12): o robô usava Ctrl+A e Esc; com um Ctrl preso o Esc
    vira Ctrl+Esc. Agora não há Esc nem Ctrl+A no robô: busca limpa com "apagar", cancelar = botão CANCELAR /
    seta voltar / "Descartar e sair", salvar = botão "CTRL+S - Salvar" (Ctrl+S só se não achar o botão). Antes
    de digitar o ajudante solta Ctrl/Shift presos (`SoltarModificadores`; trilha `soltou-tecla-presa`).
  - BARRA DE TAREFAS do Windows aparecia por cima do quiosque quando o PDV+ ia para frente: `vidro.porCima()`
    recoloca o quiosque no topo (comando `topo` do ajudante: SetWindowPos HWND_TOPMOST sem ativar/mover) a cada
    400 ms no lançamento, logo depois e a cada 2 s (não usar `moveTop` do Electron: redimensiona com zoom).
  - BARRINHA DO ROBÔ no TOPO do quiosque (antes rodapé) (pedido do técnico, 09/12): sempre visível, ~22 px, por cima até do
    "Aguarde um instante". `Servico.resumoRobo()` vai junto do estado do quiosque (`e.robo`): pronto (verde),
    esperando + MOTIVO (amarelo, linha correndo), lançando + passo + % (azul; `Robo.progresso`, o executor chama
    `aoProgresso` em cada passo), erro / robô parado / modo técnico (vermelho); contadores Fila/Erros/Sem comanda.
  - Modo técnico agora ESCONDE o quiosque (`hide`): com tela cheia o `minimize` às vezes não acontecia e o
    quiosque ficava na tela com o robô parado esperando (teste 09/12: 54 s parado até o Ctrl+Shift+M desligar).
  - `Frente` (robo.ps1): o toque no Alt voltou só como RESERVA quando o jeito sem teclas falha (sem ele o robô
    não tirava o foco de outro programa, ex. a janela do Claude no PC de teste).
  - (Descartado: caixa no mesmo PC com 2 monitores. Com o PC do quiosque dedicado, o vigia de foco a cada 2 s
    e o leitor em modo teclado continuam como estão.)
  - "Detectar velocidade" falhava porque a COM3 já estava aberta pela leitura do próprio programa:
    `Servico.detectarBalanca` responde na hora se já está lendo quadros válidos, senão pausa a leitura
    (estado "detectando" = quiosque pede atendente), testa e reabre. Só aceita quadro reconhecido.
  - VELOCIDADE (09/12, depois do 1º lançamento certo no Galpão o dono achou "muuuito lento"): estimativa só do
    robô 18 s → ~5 s (prato) e 32 s → ~9 s (prato + 2 bebidas), fora os ~2 s do "Carregando atendimento" do PDV+.
    OCR: foto ampliada 1,5x (era 2x; se a tela vier "desconhecida" relê na hora em 2x), imagem passada na MEMÓRIA
    (BMP + AsRandomAccessStream; se falhar 1x e o PNG funcionar, fica no PNG — trilha `via: mem|png`), leitura
    PARCIAL (`regiao`, pixels da janela) para as conferências (número da comanda, termo na busca, peso).
    Reaproveita a última leitura em vez de ler de novo; pausas menores (tecla 8+22 ms, clique msg 12/28+40 ms);
    teclado da quantidade em lote (comando `cliques`, 70 ms entre botões); apaga só o que há na busca; Salvar
    pelo botão já lido; `esperarTela` a cada 120-150 ms. Robô olha a fila a cada 0,3 s, começa 1,5 s depois do
    último evento do quiosque (era 3 s), conferência no banco depois de 0,3 s. `robo-ok` registra `ms` (tempo
    total) e a trilha com horário de cada passo: medir antes de mexer de novo.
    NÃO baixar mais as pausas sem medir no PC: o Flutter do PDV+ perde teclas/cliques rápidos demais.
    Medido no PC (trilha de 09/12 15h): leitura da tela inteira ~0,4-0,5 s, parcial ~0,35 s, `via: mem` funcionou.
  - "object is not iterable (cannot read property Symbol(Symbol.iterator))" (09/12 15h, 1º teste da versão rápida):
    o robô ficou rápido e leu a tela "Carregando atendimento…" logo depois do Enter no Identificador. Ela tem UMA
    linha de texto e o PowerShell DESEMBRULHA o retorno de função (1 item vira o próprio objeto, 0 vira null) →
    `linhas` chegava como objeto e o `for...of` do `reconhecer` quebrava. Corrigido nos dois lados: robo.ps1
    `$l = @(Ler-Tela ...)` (sempre lista) e `normalizarOcr` no telapdv.js. Tela "carregando" reconhecida (é só
    esperar) e tela com 0-1 linha não é relida em 2x (transição, não texto pequeno). Teste: PdvFalso
    `carregando` + `desembrulha` (reproduz o erro na versão antiga). Cuidado com qualquer função do PowerShell
    que devolve lista: usar `@(...)` ou `return ,$lista`.
  - FOTO DO PRODUTO NO QUIOSQUE (pedido do dono, 09/12): o PDV+ guarda a foto DENTRO do banco (tabela `prod_foto`:
    id_prod_foto, id_produto, foto BLOB PNG 600x600, principal, data_hora_*; Galpão: 85 fotos, ~25 MB, todas as
    bebidas). `lerCatalogo(pasta, { pastaFotos })` (da CÓPIA do banco) escolhe 1 por produto (principal; empate =
    alterada por último) e grava em %APPDATA%\Aliber Autopesagem\fotos\<id>-<hash10>.png só as que faltam (nome
    muda quando a foto muda; as que saíram são apagadas; erro de foto nunca derruba o catálogo: `erroFotos`).
    1ª leitura ~80 ms, depois ~20 ms (igual a antes). `Servico.comFotos` põe o endereço file:// em `bebidas[].foto`
    e `adicionado.foto` (o pedido da fila NÃO leva foto); `Servico.estadoQuiosque()` é o que o quiosque pede.
    `Fluxo.adicionado` {seq, codigo, nome, qtd}: 3 s (`adicionadoMs`) de foto grande + "Adicionado!" no lugar da
    frase; não aparece com aviso, balança com problema, peso estabilizando (some ao pôr o prato e não volta) ou
    "Registrado!". `seq` nunca zera (refaz a animação na mesma bebida). Lista "Seu pedido" com foto pequena.
    CSP do quiosque: `img-src 'self' data: file:`. Bebida sem foto no PDV+ = como antes. No banco de teste só 2
    bebidas têm código de barras (REFRIGERANTE LATA 7894900010015, H2OH 7896569405737): sem código não bipa.
    Ver na tela: `S=/tmp/f DADOS=/tmp/d BANCO_PDV=/caminho/navi_db.db NODE_PATH=/opt/npm-tools/node_modules
    xvfb-run -a node testes/electron-fotos.cjs` (config com balança "simulador").
- 0.2.7 (09/12 21h, PC de teste do Galpão com o BANCO NOVO do cliente):
  - O banco do PDV+ do PC de teste foi TROCADO à noite pelo cardápio novo do Galpão (130 produtos, 80 comandas,
    110 fotos; só o self tem código de barras — bebidas ainda sem). Self = "ALMOÇO DIA DE SEMANA", código 130,
    barras `20000000000017` (14 dígitos, parece ter um zero a mais), R$ 59,90/kg. O `produtoKg` antigo
    (2000000000017) sumiu → aviso "produto do self não configurado ou não encontrado"; ao corrigir, o LEITOR
    (modo teclado) digitou o código 4x no campo do Técnico. Configurado `produtoKg = 130` (código interno: não
    depende do código de barras). Pedidos de teste do banco antigo (ALMOÇO código 109) foram descartados.
    Ideia oferecida e ainda não pedida: o campo do Técnico mostrar o produto achado e não salvar código inexistente.
  - "Digitei a comanda 11, mas o número não apareceu no campo Identificador": o número ESTAVA no campo. No OCR o
    "1" do PDV+ sai como "I" e o cursor também: "11|" = "III". A conferência tirava TODOS os I/l/| do fim (para
    tirar o cursor) e sobrava "" → toda comanda terminada em 1 falhava (6 e 8 funcionavam). `numeroNoCampo`:
    junta só as palavras de "dígitos" na altura do campo, converte (digitosOcr) e aceita o número exato ou com UM
    caractere de cursor no fim; "II III" (lixo "1111") não passa. Na reserva por mensagem o "apagar" agora vai
    por tecla de verdade (por mensagem não apaga e o número era somado: "1111" na foto). Título "Comanda 1 1"
    também vale 11. Teste: PdvFalso `umComoI` (reproduz a mensagem exata na versão antiga).
- 0.2.8 (10/12 manhã, PC de teste do Galpão; PDV+ atualizou sozinho para 20.6.0 em 09/12 22h, banco v145):
  - BASE CENTRALIZADA NA NUVEM ligada no PDV+ do quiosque em 10/12 09:48 (tabela `base_centralizada`: dispositivo
    6, ambiente_servidor_cloud=1). Produtos, pontos de impressão etc. são os MESMOS de todos os aparelhos do
    restaurante: mudar no cadastro muda para todos. Depois da sincronização o banco ficou com 15 fotos (eram 110)
    e NENHUMA bebida com código de barras tem foto: a foto grande do quiosque não aparece (como planejado: sem
    foto = como antes). Para voltar, cadastrar as fotos no PDV+. 35 bebidas ganharam código de barras.
  - PAPEL NA ELGIN i9 depois do robô salvar: é o PEDIDO DE PRODUÇÃO do PDV+, não este programa (que não imprime
    nada). Todos os 130 produtos estão no ponto de impressão "BAR" (`config_ponto_impressao`: BALCÃO
    192.168.2.11:9101, BAR 192.168.2.12:9102; `produto.id_config_ponto_impressao`). Salvar comanda = imprime no
    ponto do produto, igual garçom. Não há opção por aparelho (`config_dispositivo` só tem tela ativa/auditoria).
    Solução no cadastro do PDV+ (decisão do dono, vale para todos): tirar o ponto do ALMOÇO; bebidas só se o bar
    não precisar do pedido. NÃO resolver no robô (regra do fornecedor: lançar pela tela como um operador).
  - BIPADA CAINDO NO PDV+ ("os códigos de barras estão sendo digitados na pesquisa de comandas"): leitor em modo
    teclado digita na janela com foco. Durante o lançamento (vidro: quiosque sem foco, ~8 s) ou com o foco perdido,
    ia para o PDV+ (e podia até lançar a bebida na comanda errada pela busca + Enter). GANCHO DE TECLADO no
    ajudante (`AliberGancho` no robo.ps1, WH_KEYBOARD_LL numa linha própria com laço de mensagens): com o
    quiosque VISÍVEL e o foco em OUTRO processo, segura as teclas físicas de caractere/Enter (as do robô são
    "injetadas" e passam; Ctrl/Alt/Win, Shift, setas e F passam; quiosque escondido no modo técnico = tudo passa;
    foco no quiosque ou no painel = tudo passa, o quiosque lê sozinho). Teclas rápidas (< 80 ms, leitor) + Enter =
    `{"evento":"codigo","texto"}` no stdout (Console.Out é sincronizado) → `AjudanteTela.receber` → `aoEvento` →
    `Servico.bipadaSegurada` (registro `bipada-segurada`) → `codigo()` igual ao leitor serial. Pessoa digitando
    devagar: segurado e descartado. `Servico.gancho({hwnd, ligado})` vem do main.js (quiosque pronto/aberto: liga;
    modo técnico/fechado: desliga); ajudante reabriu (`aoPronto`) = religa. Desliga com leitor serial ou Técnico >
    "Leitor em modo teclado: ... vai para o quiosque" desmarcado (`leitor.segurarBipadas`). Só no modo vidro (no
    modo "esconder o quiosque" o quiosque some durante o lançamento e o gancho não segura). Teste da decisão sem
    Windows: `testes/GanchoTeste.cs` com Mono (comando no topo do arquivo; apt mono-mcs + mono-runtime).
  - Robô achou o PDV+ na tela de CADASTRO "Produtos" (técnico cadastrou os códigos de barras e deixou lá): parou
    sem lançar (certo). Deixar o PDV+ na tela Comandas.
- 0.2.9 (10/12 10h30, depois de instalar a 0.2.8 no PC de teste; o gancho FUNCIONOU: registro `bipada-segurada`
  de bebida e da comanda "003" com o foco fora do quiosque):
  - 'A busca de produto do PDV+ não abriu (procurando "ALMOÇO DIA DE SEMANA")' na comanda 3 (nova): o nome ESTAVA
    no campo ("ALMOÇO DIA DE SEMANAI"), mas `naLinha` só aceitava palavras que COMEÇAM 20 px depois da lupa e o
    "ALMOÇO" começa ~17 px depois (com o título lido 4 px diferente, a lupa calculada andou) → sobrava "DIA DE
    SEMANAI" e o começo do nome não aparecia. E a 2ª tentativa clicava na lupa — com a busca aberta ali fica o X
    que FECHA a busca — e digitava no nada. Agora: vale o MEIO da palavra depois de lupa+8 px, o "X" sozinho não
    conta, o nome também vale pelos 5 últimos caracteres (campo rolado) e cada tentativa decide pela última
    leitura: texto na linha OU "X" no lugar da lupa = aberta → clica no CAMPO e apaga (2ª: termo inteiro + 4).
    Teste: PdvFalso `buscaColada`, `xNaBusca`, `buscaSomeNaLeitura` (reproduz a mensagem exata na 0.2.8).
  - BEBIDA SÓ POR EAN-13 (pedido do dono): `classificar` → produto só com 13 números e dígito verificador certo
    (`eanValido`); senão `naoEan` = aviso "Código não aceito / Bipe o código de barras da embalagem (13 números)"
    e registro `codigo-recusado`. Comanda (até `comandaMaxDigitos`) continua igual. Técnico > "Bebida bipada:
    aceitar também EAN-8" (`fluxo.aceitarEan8`, desmarcado). No banco do Galpão 5 bebidas só têm EAN-8 (Coca mini
    e Coca Zero mini 200 ml, Heineken, Heineken Long Neck, Original) e ficam recusadas; o ALMOÇO (14 dígitos)
    também. Produto de quilo (unidade KG ou o `produtoKg`) bipado = "Esse produto é vendido por quilo".
- Comanda 1 do PC do dono ficou com itens de teste (ALMOÇO 0,452 + FANTA 2L): o dono cancela.
- UMA TELA SÓ, sem hardware (pedido do dono): MODO VIDRO (app/main.js `vidro`). Quiosque sempre por cima,
  em tela cheia, `setContentProtection` (fora das capturas: o OCR enxerga o PDV+ por baixo). Durante o
  lançamento (`executor.usaTela`): `setIgnoreMouseEvents(true)` + `setFocusable(false)` (mouse/teclado do robô
  chegam no PDV+), tela "Aguarde um instante…"; depois devolve o foco ao quiosque. Mesma técnica da faixa do
  Faturador. O robô de tela só começa com o quiosque livre (`Servico.quiosqueLivre`: início/concluído, balança
  vazia, 1,5 s sem evento — era 3 s) para nenhuma bipada (modo teclado) cair no PDV+.
- Alternativas se o vidro falhar no PC: mensagens direto na janela do PDV+ (PostMessage/UI Automation, sem
  foco) ou driver de monitor virtual (software gratuito). Sessão RDP em loopback: não (licença do Windows).

- 0.3.0 (10/12, depois do erro da comanda 1 no PC de teste; pedido do dono: "o usuário vai fazer 100% errado, cerque
  isso, rode vários backtests"):
  - COMANDA 1: o "1" SOZINHO no campo Identificador (traço fino + cursor) não sai no OCR ("Identificador | Buscar")
    e o robô desistia depois de 4 tentativas. `abrirComanda`: campo "vazio" = relê só o campo em 3x; continua vazio e
    o número só tem "1" (`numeroFino`) = Enter assim mesmo e a prova é o TÍTULO "Comanda N" (comanda errada = sai
    sem salvar e tenta de novo; lista parada 3,5 s = o Enter não fez nada). Título "Comanda" sem número (só com o
    botão Salvar) = relê o título em 3x; só a comanda 1 é aceita sem número. Zeros na frente valem ("008" = 8).
    Apagar no campo = o que há nele + 4 (sobra de bipada de 13 números).
  - robo.ps1 `teclasmsg`: dígito só por WM_CHAR. Com WM_KEYDOWN junto, o PDV+ 20.6.0 recebia 2 vezes ("1" virou
    "11" na foto de 10/12 13:47: o TranslateMessage do Flutter cria outro WM_CHAR do KEYDOWN).
  - TOTAL DA COMANDA como juiz (`totalDaTela`, painel da direita "Total R$ X"): cada item tem que somar o valor dele
    (passos levam `valor`: preço da bebida, kg x preço do self). Não subiu em 2,5 s e o termo continua na busca = o
    Enter se perdeu: Enter de novo (só com o total como prova). Subiu ~2x = entrou 2 vezes: sai sem salvar. Total
    ilegível ou item sem preço = como antes. NÃO dar 2º Enter sem o total: no 20.6.0 a busca às vezes fica ABERTA
    com o código depois que o produto entra (trilha de 10/12 13:47).
  - Busca: o termo tem que aparecer INTEIRO (`termoInteiro`: letra trocada pelo OCR passa, 1 a cada 10; letra
    FALTANDO não), 3 tentativas. "Nenhum produto encontrado" = clica em "Todos" e repete 1 vez. CONFIRMAR do peso e
    botão Salvar: clique perdido (diálogo/comanda ainda na tela muito depois) = clica de novo 1 vez (salvar leva ≤ 1 s).
  - Robô: erro seguro tenta 5 vezes (30 s, 30 s, 2 min, 5 min); pausa segura (PDV+ fechado, outra tela...) se
    desfaz sozinha em 60 s (`retomaEmS` na barrinha). Dúvida nunca se desfaz sozinha.
  - BALANÇA Prix 3 (muda com o prato vazio): troca rápida de prato (< 2,5 s) = o prato novo era tomado pelo anterior
    travado e NUNCA pesado. `Prato.saiu`: quadro caindo (< 60% do registrado) + balança calada > ~1,2 s = saiu; o
    quadro velho não vira prato novo (`semQuadroVelho`). Prato que "some" antes de pesar com comanda guardada fecha
    só as bebidas que já estavam quando ela foi bipada.
  - BACKTEST (`testes/backtest.js`, com semente): quiosque (clientes reagindo à tela, 10 tipos de erro de cliente,
    balança Prix 3 ou que manda zero), robô (PdvFalso com ~25 manias: OCR, perda de tecla/clique, busca aberta,
    janela por cima, Enter dobrado, sem total...) e ponta a ponta. Regras que nunca podem quebrar = VIOLAÇÃO. Rodado
    16.000 cenários do quiosque + 600 do robô + 160 ponta a ponta: 0 violações; robô 99,5% dos possíveis (o resto =
    perda de tecla extrema, para sem lançar). Risco que sobra (sem solução sem tela de toque): quem sai sem bipar e o
    próximo só bipa BEBIDA — a bebida do próximo junta com o prato abandonado (~0,4% dos clientes na simulação).
  - Não vista na tela ainda: a releitura em 3x, o título sem número e o total na tela vêm de fotos; conferir a trilha
    (`campo-3x`, `enter-sem-ver`, `total-inicial`) no primeiro teste no PC.

- 0.3.1 (15/12, relatório do PC do DONO — desktop com dois PDV+: C:\PDV+ é o usado; C:\Aliber Sistema é outro,
  antigo — pasta do PDV+ no Técnico tem que ser C:\PDV+; self de teste "TESTE" código 60, R$ 59,90/kg):
  - Busca pelo NOME que acha mais de um produto ("TESTE" e "TESTE 2") = aviso "Mais de um produto encontrado.
    Selecione qual deseja inserir." (antes: "O teclado de peso do TESTE não abriu"). Agora fecha o aviso e clica no
    cartão da grade com o nome EXATO (`cartaoDoProduto`: palavras próximas na mesma linha, abaixo do "Todos", à
    esquerda de "Itens vendidos"); sem cartão único = para sem lançar com mensagem para deixar o nome único.
  - Tela da comanda ainda ENTRANDO logo depois do Enter (leitura com "[Ide" e o título 33 px fora do lugar): lupa e
    "Todos" clicados no lugar errado. `telaParada`: relê até o título parar e sem sobra da lista (máx. ~1,5 s).
  - Balança: "manda vazio" só aprende com ZERO de verdade (< 0,0005). A Prix 3 do dono mandou 0,002 (resto no prato
    da balança) sem parar, aprendeu errado e, quando zerou e calou, virou "cabo solto" reabrindo a COM a cada 10 s.
  - Visto no teste do dono (não é erro): tirar e recolocar o mesmo prato = dois pratos (regra "dois pratos de peso
    igual são dois pratos"); PDV+ deixado na tela de cadastro = robô para e tenta de novo sozinho em 60 s.

- 0.3.2 (15/12, pedido do dono: otimizar o tempo do robô sem comprometer nada; "a tela Aguarde é necessária?"):
  - Medido no PC do dono: robô ~5 s (bebida) / ~6,5 s (prato), ~60% disso é OCR de conferência; antes dele, 1,5-6 s
    esperando o quiosque ficar livre; e o próximo cliente parado na tela "Aguarde". Decisão: NÃO cortar
    conferências nem pausas (é onde o Flutter perde teclas); o cliente é que não espera mais o robô.
  - LANÇAMENTO EM SEGUNDO PLANO (`robo.quiosqueDurante: "fundo"`, padrão; "vidro" antigo vira "fundo" no
    `dados.config()`): o quiosque continua funcionando por cima, só fica sem pegar o foco do teclado
    (`setFocusable(false)`, o teclado do robô vai para o PDV+); SEM `setIgnoreMouseEvents` e sem tela "Aguarde" (o
    robô clica por MENSAGEM). `Servico.motivoOcupado` não espera o cliente terminar (só modo técnico e painel em
    uso). `Servico.modoDurante()` decide a cada lançamento: "fundo" só com a bipada protegida (leitor serial, ou
    gancho CONFIRMADO pelo ajudante: `ganchoAtivo` da resposta do comando `gancho`) e clique por mensagem
    (`executor.cliqueReal` falso); senão "aguarde" (jeito até a 0.3.1). Lançamento em fundo que falhou sem lançar =
    a próxima tentativa usa "aguarde" (`Robo.forcarAguarde`). Registro `robo-modo` em cada lançamento. Técnico >
    "Durante o lançamento": segundo plano (recomendado) / tela Aguarde / esconder.
  - GANCHO e troca de foco no MEIO da bipada (`AliberGancho.Decidir`): bipada que começou segurada termina no gancho
    mesmo se o foco voltar ao quiosque (antes o quiosque recebia só o fim: "016" virava comanda 6); começo foi para
    o quiosque e o resto veio para o gancho = o resto é descartado (`Cortados`, evento `cortada` → registro
    `bipada-cortada` + aviso "Bipe de novo"; o quiosque descarta o começo sem Enter). Testes no GanchoTeste.cs.
  - Ainda não visto no PC: conferir no 1º teste que o cliente consegue pesar/bipar durante o lançamento e que
    nenhuma bipada aparece no PDV+ (registro `bipada-segurada` durante `robo-modo fundo`).

- 0.3.3 (15/12, pedido do dono: "comandos por voz de acordo com as instruções da tela", voz do Windows):
  - O QUIOSQUE FALA (speechSynthesis do Chromium = vozes SAPI do Windows; escolhe pt-BR, de preferência "Maria").
    O `Fluxo` decide O QUE falar (`falar(texto, {sempre})` → `estado().fala = {seq, texto}`); a tela do quiosque
    fala quando `fala.seq` muda (ao abrir não repete a última). Momentos: peso registrado ("Peso registrado.
    Retire o prato e bipe sua comanda."), cada bebida ("Bebida adicionada."), comanda ("Comanda 16 registrada.
    Obrigado!"), todos os avisos (`avisar` fala "texto. detalhe" via `textoFalado`: sem ✓, sem parênteses, sem
    números de 5+ dígitos) e prato anterior sem comanda (só com o peso parado ou depois de 2,5 s, para o prato
    posto de volta ouvir só "Este prato já foi pesado"). Calado enquanto pesa e na contagem. Aviso que responde a
    uma bipada (`naBipada`) fala sempre; o que volta a cada leitura da balança fala 1 vez (4 s sem ele = de novo).
    Fala nova corta a anterior (`speechSynthesis.cancel`).
  - Config `voz: { ligada, volume 0-100, velocidade }` (Técnico > "Voz do quiosque", botão "Testar voz" fala no
    painel e diz qual voz achou). Vai junto do estado do quiosque (`e.voz`). `autoplayPolicy:
    "no-user-gesture-required"` no webPreferences (bipada pelo gancho não é "gesto" para o Chromium). A tela manda
    qual voz achou / erro de fala para o registro (`voz`, canal `voz:info`). Sem voz pt no Windows = não fala;
    instalar em Configurações > Hora e idioma > Fala > Adicionar vozes > Português (Brasil). Precisa caixa de som.
  - main.js: o último estado sempre chega ao quiosque (antes, dentro dos 200 ms, esperava a consulta de 1 s).
  - Teste no Linux com voz falsa: `testes/electron-voz.cjs` (rodar na cópia com node_modules; config com balança "simulador").

- 0.3.4 (16/12, relatório do Galpão no 1º almoço com clientes; o dono cogitou "puxar a tomada"):
  - COMANDA 53: 3 pedidos, 15 tentativas iguais, o robô NUNCA apertou Enter. A foto mostra "53|" certo no campo; o
    OCR leu "sal" (5=s, 3=a, cursor=l) e em 3x nada. 4ª comanda com erro na leitura do campo pequeno (1, 6, 11, 53).
    Correção de raiz (`abrirComanda`): a leitura do campo virou ATALHO, não trava. Campo com algo ILEGÍVEL (letra que
    não é dígito) = Enter na hora; vazio = Enter para traço fino ou a partir da 3ª tentativa; OUTRO número legível =
    digita de novo, e só dá Enter se o mesmo tamanho for lido IGUAL 2 vezes (OCR lendo sempre errado) ou na última.
    A prova é o TÍTULO "Comanda N" (letra grande; 41 de 41 certos nos registros) e depois o banco. Comanda errada =
    sai sem salvar. "Comanda não encontrada" depois de Enter sem ver = tenta de novo (2x = não existe). Trilha:
    `enter-sem-ver` com `campo` (ilegivel/vazio/outro) e `lido`. PdvFalso `campoIlegivel` (0-9 viram letras; 3x = nada);
    backtest com essa mania (25%): 0 falhas por ela; com 15% de teclas perdidas abriu a 53 em 100/100 (18 comandas
    erradas abertas e descartadas, nenhuma salva).
  - TESTE DAS COMANDAS (Painel > Teste > "Testar todas as comandas"; `Servico.iniciarTesteComandas`, executor
    `testarComanda`): abre cada comanda do cadastro (comanda_config) como num lançamento e sai SEM SALVAR. O robô da
    fila espera (`motivoOcupado` e `Robo.bloqueado`: nem o "Lançar agora" passa). Retrato do banco
    (`pdv.retratoDasComandas`, 1 cópia) antes, depois das 3 primeiras (se o PDV+ guardar algo ao abrir e sair, PARA)
    e no fim (`diferencasComandas`, só das testadas). Comandas abertas antes = pede confirmação. Resultado em
    <dados>/teste-comandas.json, no painel (verde = pelo campo, amarelo = pelo título, vermelho = falhou) e no
    relatório (seção TESTE DAS COMANDAS + o .json). Registro `teste-comandas-inicio/fim`, `teste-comanda-falhou`
    (com trilha). Critério combinado com o dono: alguma comanda falhar no teste = reconsiderar o projeto.
  - Backtest: a regra "PDV+ ficou com itens não salvos" só vale se o robô mexeu no PDV+ (semente 118 sem pedidos).
  - Ainda não corrigido (aguarda o dono): PDV+ fechado gasta as 5 tentativas (pedidos param em erro e não vão
    sozinhos quando o PDV+ abre); Autopesagem abre com o Windows (HKCU Run) e o PDV+ não; pendentes sem ninguém
    resolver (16 no dia 16/12); prato posto de volta depois da comanda vira pendente.

- 0.3.5 (17/12, Galpão: o cliente criou usuários no PDV+ — Geilson, Julia, Luyla):
  - Depois do Salvar o PDV+ 20.6.0 abre "Selecione o atendente" (nome em cima, usuário embaixo, CANCELAR). A comanda
    AINDA NÃO foi salva: escolher o nome salva e volta para a lista (sem outro passo); CANCELAR volta para a comanda.
    Na 0.3.4 o robô via "Comanda 21" atrás (escurecida, sem o botão Salvar legível), esperou 8 s e deixou em dúvida.
  - `reconhecer` → tela "atendente" ("Selecione o atendente", ou "atendente" + CANCELAR sem CONFIRMAR) antes da
    quantidade. `atendenteNoDialogo(tela, nome)`: linhas entre o título e o CANCELAR (sem a inicial da bolinha),
    nome com 1 letra trocada a cada 6 aceito, nome + usuário iguais = 1 linha (40 px); 2 linhas = ambíguo.
    `escolherAtendente` (depois do Salvar e do "salvar de novo"): clica no nome; lista em 2 s = ok; diálogo ainda
    lá = clique perdido, clica de novo (1x); outra tela = espera a lista 6 s, senão dúvida. Nome não achado (relê
    em 2x antes), vazio ou repetido = CANCELAR + sair sem salvar (`cancelarAtendente`: nada lançado + robô pausa).
    `descartar`/`irParaLista` cancelam o diálogo (PDV+ largado nele = CANCELAR + descartar).
  - Config `robo.atendente` (padrão "Geilson"; Técnico > PDV+ > "Atendente do robô"; executor recebe função, muda
    sem reabrir). Trilha: `atendente` (nome, achado, nomes da lista), `atendente-2x`, `atendente-ok`.
  - PdvFalso `atendentes` (+ `atendenteOcr`, `atendentePerdeClique`); backtest `pedeAtendente` (30%).

- 0.3.6 (17/12 12h28, Galpão, COMANDA 45 em dúvida; os outros pedidos o dono lançou com "Lançar agora"):
  - "45|" lido "431" (5 = 3, cursor = 1) → 2ª tentativa do `abrirComanda` usou o CLIQUE REAL (jeito 2) → abriu →
    o robô "aprendeu" `modoClique = real`. No SEGUNDO PLANO o quiosque fica por cima sem `setIgnoreMouseEvents`: a
    lupa (3x) e a seta voltar (4x) caíram no QUIOSQUE → busca não abriu, não saiu sem salvar → dúvida (foto: comanda
    45 aberta, vazia, R$ 0,00 — nada lançado). E o clique real ficou guardado: os pedidos seguintes foram na tela
    "Aguarde" (`cliqueReal` → `modoDurante` = aguarde).
  - Correção: `executor.prepararTela(modo)` (Robo antes de cada lançamento e o teste das comandas): no "fundo"
    `cliqueRealPermitido = false` e `clicar` troca real por mensagem (trilha `clique-real-bloqueado`).
    `abrirComanda`: só passa para o próximo jeito quando o campo ficou VAZIO (texto no campo, mesmo lido errado =
    o clique funcionou, digita de novo do mesmo jeito); só troca o clique guardado com PROVA (campo vazio com o
    jeito antigo e texto com o novo). Busca: 3ª tentativa com o outro clique (se permitido); seta voltar no
    `descartar` alterna o clique (se permitido).
  - PdvFalso `quiosquePorCima` (clique real cai no quiosque enquanto `fundoAgora`), `campoTroca` (OCR troca dígito
    no campo), `msgCliqueNaoChega`; reproduz a mensagem exata na 0.3.5. Backtest: `campoTroca`, `quiosquePorCima`,
    Robo com `modoTela`/vidro como o Servico e VIOLAÇÃO se algum clique real cair no quiosque.
  - Visto no mesmo relatório (sem mudança no programa): o cliente da 45 bipou "045" de novo às 12:28:10 (pedido
    dela "sendo lançado") e um prato de 0,562 kg pesou às 12:28:13; a comanda 46 bipada às 12:28:36 fechou esse
    prato (46 ficou com 0,562 + 0,388). Pode ser o 2º prato da 45 (comanda antes do prato não fica guardada).

- 0.3.7 (23/12, Galpão: "a mesma comanda aberta em mais de um lugar, deu erro no PDV+ e o robô travou"; o relatório
  .zip foi apagado e não veio — o texto exato do aviso do PDV+ ainda NÃO foi visto; pedir um relatório novo):
  - `reconhecer`: qualquer aviso "Ops!"/"Atenção" com OK vira tela "aviso" com `texto` (linhas entre o título e o OK;
    antes um aviso desconhecido passava despercebido e a tela era lida como comanda/lista). `avisoDeOutroAparelho`
    (padrão largo: outro dispositivo/aparelho/terminal, em uso, sendo utilizada/editada/alterada, bloqueada,
    sincroniz, versão...) = aviso "outro-aparelho".
  - Ao ABRIR: "outro-aparelho" = fecha, sai sem salvar e ErroRobo nadaLancado SEM pausar (os outros pedidos seguem;
    esse repete 30 s, 30 s, 2 min, 5 min). Trilha `comanda-em-outro-aparelho` + foto. Aviso na busca: mensagem com o
    texto do PDV+. Ao SALVAR: aviso (`avisoAoSalvar`) = guarda o texto + foto, fecha e para como dúvida.
  - DÚVIDA RESOLVIDA PELO BANCO (`Robo.resolverDuvida`, antes de travar): `conferencia.depois(item, antes,
    { limiteMs: 6000 })`. Gravou tudo = "conferido" (registro `duvida-resolvida`) e `executor.limpar()` fecha o que
    ficou; NADA novo na comanda (e o banco foi lido: `semLeitura` nunca conta) + `limpar()` voltou para a lista =
    erro seguro que repete sozinho (registro `duvida-desfeita`); parte gravada, banco ilegível ou não sai da comanda =
    dúvida + pausa como antes. Só vale porque item nenhum entra antes do TÍTULO da comanda certa ser conferido.
    Depois de um lançamento "ok" em que o banco não mostra nada continua dúvida (conservador).
  - Relatório: cópia dos 10 últimos .zip em <dados>\relatorios (%APPDATA%\Aliber Autopesagem\relatorios).
  - PdvFalso `emOutroAparelho` {n: vezes}, `conflitoAoSalvar` (não grava + aviso), `gravaEAvisa` (grava + aviso);
    backtest com as três (sem violação).
  - Recusa do PDV+ (`ErroRobo.causa = "pdv"`: outro aparelho, aviso ao salvar) NÃO liga `forcarAguarde` (a tela
    "Aguarde" só cobriria o quiosque; o problema não é tecla/clique perdido).
  - FAIXA DA BALANÇA SEMPRE NA TELA (pedido do dono, mesmo dia: "a barrinha da estabilização some ao bipar a comanda"):
    embaixo do quiosque, peso + barra + valor, em TODOS os momentos (por cima até da tela "Aguarde"). Antes a barra só
    existia na fase "pesando", o trilho vazio (#16233a no fundo #0f2a55) era quase invisível — barra que voltava a 0
    (mão no prato ao bipar) parecia sumir — e a comanda bipada no meio virava "Comanda N recebida / Aguarde o peso
    estabilizar" no lugar da frase. `Fluxo.pesagem()` → `estado().pesagem` {estado: livre|pesando|registrado|espera|
    tara|problema, progresso, texto}. Frases: início "Coloque seu prato na balança e aguarde o sinal" / "ou bipe sua
    bebida"; pesando "Aguarde o sinal" / "Não toque no prato". Comanda no meio da pesagem: frase NÃO muda, sem
    aviso e sem voz; fica em `comandaGuardada` (quadro "Seu pedido": "✓ Comanda N · registra quando o peso der o
    sinal") + bip curto. Número da comanda no meio da tela só no "Registrado!". Barra que volta > 25% = "Mexeu no
    prato · recomeçando" (2 s, na tela). Backtest: VIOLAÇÃO se a faixa some na pesagem ou a frase da comanda aparece nela.
  - SINAL: `Fluxo.soar("sinal"|"bip")` → `estado().som` {seq, tipo}; a tela toca por WebAudio ("plim" de 2 tons no
    registro do peso, faixa pisca em verde; a voz entra 450 ms depois). `voz.sinal` (Técnico > Voz > "Sinal sonoro",
    botão "Ouvir o sinal"), volume da voz.
  - LOGO E CORES DO RESTAURANTE (pedido do dono): Técnico > "Aparência do quiosque": Escolher logo (PNG/JPG;
    main.js `lerLogo` com nativeImage: até 640 px + versão ~100 px; formato do toBitmap descoberto com um PNG de 2
    pixels — BGRA/RGBA, alfa pré-multiplicado), `Servico.prepararLogo` grava <dados>\marca\logo-<sha1 10>.png e lê
    as cores (`core/cores.js extrairPaleta`: fundo da borda do JPG ignorado, cores vivas primeiro), cor sugerida =
    1ª; quadradinhos com as cores da logo + seletor de cor + "Cores da Aliber"; "Cartão claro atrás da logo"
    (`placa`: automático = fundo próprio do JPG ou branco se ≥ 6% do desenho é escuro; o técnico liga/desliga
    vendo a prévia); frase de boas-vindas. Só vale depois de "Salvar configurações" (config `marca` {logo, cor,
    placa, boasvindas, cores}); logos velhas saem da pasta. `temaDaCor(cor)`: fundo escuro no tom da cor
    (L 11%), destaque com contraste ≥ 4,5 no fundo, cinza/preto/branco = grafite; verde/amarelo/vermelho continuam
    ok/aviso/erro. Quiosque: `e.marca` {logo (file://), placa, boasvindas, tema} → variáveis CSS; logo grande + boas-
    vindas na tela inicial, pequena no topo nas outras, "Aliber Autopesagem" discreto ao lado do relógio. Frase
    encolhe até caber (`caber()`), testado em 1024x768, 1366x768 e 1920x1080.
    Teste visual: `testes/electron-marca.cjs` (cópia do app com outra senha de técnico; `ALIBER_LOGO_TESTE` no lugar
    da janela de escolher arquivo, só com ALIBER_DEV). Electron está em /home/claude/marketingaliber/
    aliber-autopesagem/node_modules (NODE_PATH com o playwright de /opt/npm-tools).

- 0.3.8 (28/12, pedido do dono: "opção de não ser prato"): MODO DO QUIOSQUE `fluxo.modo` = "restaurante" (padrão,
  prato + bebida) ou "padaria" (pão + produto). Técnico > Quiosque e leitor > "Modo do quiosque". TODAS as frases da
  tela/voz que dizem o que se pesa ficam em `core/termos.js` (MODOS; `Fluxo.t`; `estado().termos` {item,
  pesandoNoPedido, mexeu} para a tela; canal `modo:termos` para a prévia e o "Testar voz" do Técnico). Padaria:
  "Pese seu pão e aguarde o sinal / ou bipe seu produto", "Não toque no pão", "Retire o pão", "Pão anterior sem
  comanda", "Produto adicionado.", "Obrigado! Volte sempre"... O fluxo é o MESMO: o peso vai para o `produtoKg`
  (no Técnico agora "produto vendido por quilo"). Painel com palavras neutras ("Pesagens pendentes", "Colocar
  peso", "Produto por quilo") e "Prato"/"Pão" nas linhas do pedido. Novo modo = copiar um bloco do MODOS (o teste
  confere que todo modo tem todas as frases) e pôr a opção no select `c-f-modo`. Backtest: sementes ímpares no modo
  padaria (sem gastar sorteio) e VIOLAÇÃO se aparecer prato/bebida/self-service/apetite na tela ou na voz.
- 0.3.8 também: ÍCONE NOVO (pedido do dono, 29/12): o "A" vermelho do logo da Aliber (#e02424, vetorizado com
  potracer a partir do PNG do dono) pousado no prato de uma BALANÇA BRANCA, fundo #060e5c. Fontes em
  ferramentas/icone/ (icone.svg ≥ 48 px; icone-pequeno.svg 16-32 px, A maior e balança simples) → rsvg-convert →
  build/icon.ico (7 tamanhos, PNG) = app/assets/icon.ico; app/assets/icon.png (janelas, marca no quiosque/painel);
  bandeja = icon.ico no Windows. O .EXE agora leva o ícone e o nome ("Aliber Autopesagem" no Gerenciador de
  Tarefas, antes "Electron"): electron-builder 26 edita os recursos com `resedit` (sem wine) → build com
  `-c.win.signExecutable=false` (só pula a assinatura). Atalhos/“Programas instalados” apontavam para
  resources\app\build\icon.ico, que nunca entrou no pacote (ícone do Electron): agora app\assets\icon.ico.

## Testes
- `node testes/rodar.js` (fluxo, fila, robô, balança, leitor; banco real com `BANCO_PDV=/caminho/navi_db.db`).
- `node testes/backtest.js` (padrão 1500 quiosque + 300 robô + 100 ponta a ponta, ~70 s; `--rapido`;
  `--quiosque N --robo N --ponta N --semente S --ver`). Falhou numa semente = repete igual com `--semente`.
  Para ver o quiosque passo a passo: `simularQuiosque(s, { espiar })`. Rodar antes de publicar.
  NUNCA subir o banco do cliente para o GitHub (está no .gitignore: *.db).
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
- Gerar versão (sem wine): aumentar version; `npx electron-builder --win dir --x64 -c.win.signExecutable=false
  --publish never` (gera instalador/win-unpacked com ícone e nome no .exe; desde a 0.3.8 — antes
  `signAndEditExecutable=false` deixava o .exe do Electron) e `makensis -V2 -DVERSAO=X.Y.Z
  -DORIGEM=instalador/win-unpacked ferramentas/instalador.nsi` (makensis do Ubuntu: `apt-get install nsis`).
  Conferir com `7z x` do .exe que resources/app tem os arquivos novos (e com resedit o ícone/nome do .exe).
- Publicar: ramo `versao-X.Y.Z` só com `AliberAutopesagem-Instalador.exe` (renomeado) e `NOTAS.md`; disparar
  `gh api -X POST repos/marketingaliber/aliber-autopesagem/actions/workflows/publicar.yml/dispatches -f ref=main -f 'inputs[versao]=X.Y.Z'`
  ou o dono clica em Actions > Publicar versão. O workflow cria a release e apaga o ramo.
- Nunca subir dados de clientes (bancos .db, fila.json).
