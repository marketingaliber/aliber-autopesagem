// Teste da DECISÃO do gancho de teclado (AliberGancho.Decidir, em core/ps/robo.ps1), sem Windows.
// Roda no Linux com Mono (o C# do robo.ps1 é extraído e compilado junto, nas regras do C# 5 do PowerShell 5.1):
//   s=$(grep -n '^Add-Type -TypeDefinition @"' core/ps/robo.ps1 | cut -d: -f1); e=$(awk 'NR>'$s' && /^"@/ {print NR; exit}' core/ps/robo.ps1)
//   sed -n "$((s+1)),$((e-1))p" core/ps/robo.ps1 > /tmp/AliberTela.cs
//   mcs -langversion:5 -r:System.Drawing.dll -out:/tmp/gancho.exe /tmp/AliberTela.cs testes/GanchoTeste.cs && mono /tmp/gancho.exe
using System;
using System.Collections.Generic;

public static class GanchoTeste {
  static int falhas = 0;
  static uint t = 100000;   // relógio das teclas (ms)

  class Res { public int seguradas; public int passaram; public List<string> codigos = new List<string>(); }

  // digita o texto (+ Enter) com `intervalo` ms entre teclas, descendo e subindo como um teclado de verdade
  static Res Digitar(string texto, uint intervalo, bool fisica, bool naTela, bool focoNoQuiosque, bool atalho) {
    Res r = new Res();
    string tudo = texto + "\n";
    for (int i = 0; i < tudo.Length; i++) {
      bool enter = tudo[i] == '\n';
      uint vk = enter ? 0x0Du : (uint)char.ToUpperInvariant(tudo[i]);
      char c = enter ? '\0' : tudo[i];
      t += intervalo;
      for (int fase = 0; fase < 2; fase++) {
        string cod;
        bool segurou = AliberGancho.Decidir(fisica, naTela, focoNoQuiosque, atalho, vk, c, fase == 0, t, out cod);
        if (fase == 0) { if (segurou) r.seguradas++; else r.passaram++; }
        if (cod != null) r.codigos.Add(cod);
      }
    }
    t += 5000;   // pausa grande entre um caso e outro
    return r;
  }

  static void Conferir(string nome, bool ok) { Console.WriteLine((ok ? "ok    " : "FALHOU ") + nome); if (!ok) falhas++; }

  public static int Main() {
    Res r;
    r = Digitar("7894900010015", 12, true, true, false, false);
    Conferir("leitor com o foco no PDV+: segura as 14 teclas e manda o código", r.seguradas == 14 && r.passaram == 0 && r.codigos.Count == 1 && r.codigos[0] == "7894900010015");

    r = Digitar("008", 8, true, true, false, false);
    Conferir("cartão de comanda 008", r.codigos.Count == 1 && r.codigos[0] == "008");

    r = Digitar("7894900010015", 12, true, true, true, false);
    Conferir("foco no quiosque/painel: tudo passa (o quiosque lê sozinho)", r.seguradas == 0 && r.passaram == 14 && r.codigos.Count == 0);

    r = Digitar("7894900010015", 12, true, false, false, false);
    Conferir("quiosque escondido (modo técnico): tudo passa", r.seguradas == 0 && r.codigos.Count == 0);

    r = Digitar("2", 12, false, true, false, false);
    Conferir("teclas do robô (injetadas): passam para o PDV+", r.seguradas == 0 && r.passaram == 2);

    r = Digitar("P", 12, true, true, false, true);
    Conferir("Ctrl/Alt/Win apertado (atalhos do técnico): passa", r.seguradas == 0 && r.passaram == 2);

    r = Digitar("12", 250, true, true, false, false);
    Conferir("pessoa digitando devagar: segura, mas NÃO vira código", r.seguradas == 3 && r.codigos.Count == 0);

    string cod;
    bool seta = AliberGancho.Decidir(true, true, false, false, 0x25, '\0', true, t += 10, out cod);
    Conferir("seta/F1/Shift (sem caractere): passa", !seta && cod == null);

    // começou a digitar devagar e depois veio o leitor: só o código do leitor
    Digitar("9", 0, true, true, false, false);   // "9" + Enter imediatos: vira código "9"? (leitor rápido) -> aceitável
    t += 3000;
    AliberGancho.Decidir(true, true, false, false, (uint)'5', '5', true, t, out cod);   // tecla solta
    t += 400;                                                                          // pausa (pessoa)
    List<string> cods = new List<string>();
    foreach (char ch in "78908901\n") {
      t += 10; bool en = ch == '\n';
      AliberGancho.Decidir(true, true, false, false, en ? 0x0Du : (uint)ch, en ? '\0' : ch, true, t, out cod);
      if (cod != null) cods.Add(cod);
    }
    Conferir("tecla solta antes da bipada não entra no código", cods.Count == 1 && cods[0] == "78908901");

    r = Digitar("78908901", 12, true, true, false, false);
    Res r2 = Digitar("78908901", 12, true, true, false, false);
    Conferir("duas bipadas seguidas = dois códigos", r.codigos.Count == 1 && r2.codigos.Count == 1);

    r = Digitar(new string('7', 100), 5, true, true, false, false);
    Conferir("código enorme é cortado em 64", r.codigos.Count == 1 && r.codigos[0].Length == 64);

    // 0.3.2: foco trocando NO MEIO da bipada (robô lançando por baixo do quiosque)
    // a) começou com o foco no PDV+ (segurado) e o foco voltou para o quiosque no meio: o código inteiro sai aqui
    cods = new List<string>(); int passaram = 0;
    string cartao = "016\n";
    for (int i = 0; i < cartao.Length; i++) {
      bool en = cartao[i] == '\n'; t += 10;
      bool foco = i >= 1;                                                        // foco voltou depois do "0"
      for (int fase = 0; fase < 2; fase++) {
        bool seg = AliberGancho.Decidir(true, true, foco, false, en ? 0x0Du : (uint)cartao[i], en ? '\0' : cartao[i], fase == 0, t, out cod);
        if (fase == 0 && !seg) passaram++;
        if (cod != null) cods.Add(cod);
      }
    }
    Conferir("bipada começou fora e o foco voltou ao quiosque no meio: código inteiro pelo gancho (não '16')", cods.Count == 1 && cods[0] == "016" && passaram == 0);
    t += 5000;
    // b) começou no quiosque ("01" foi para ele) e o foco saiu no meio: o resto ("6") é descartado, não vira comanda 6
    cods = new List<string>(); int antes = AliberGancho.Cortados;
    for (int i = 0; i < cartao.Length; i++) {
      bool en = cartao[i] == '\n'; t += 10;
      bool foco = i < 2;
      for (int fase = 0; fase < 2; fase++) {
        AliberGancho.Decidir(true, true, foco, false, en ? 0x0Du : (uint)cartao[i], en ? '\0' : cartao[i], fase == 0, t, out cod);
        if (cod != null) cods.Add(cod);
      }
    }
    Conferir("bipada começou no quiosque e o foco saiu no meio: o pedaço é descartado (não vira comanda 6)", cods.Count == 0 && AliberGancho.Cortados == antes + 1 && AliberGancho.UltimoCortado == "6");
    t += 5000;
    r = Digitar("7894900010015", 12, true, true, false, false);
    Conferir("depois disso, bipada normal volta a funcionar", r.codigos.Count == 1 && r.codigos[0] == "7894900010015");
    // pessoa digitando no quiosque e, bem depois, bipada com o foco no PDV+: não é corte
    Digitar("ab", 12, true, true, true, false);
    r = Digitar("008", 8, true, true, false, false);
    Conferir("tecla no quiosque bem antes não corta a bipada seguinte", r.codigos.Count == 1 && r.codigos[0] == "008");

    Console.WriteLine(falhas == 0 ? "gancho: tudo certo" : ("gancho: " + falhas + " falha(s)"));
    return falhas == 0 ? 0 : 1;
  }
}
