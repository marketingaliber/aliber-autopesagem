# Aliber Autopesagem - ajudante do robo na tela do PDV+ (Windows PowerShell 5.1).
# Fica aberto recebendo um comando JSON por linha e respondendo um JSON por linha.
#   janela   -> acha a janela do PDV+ (processo pdv_mais) e devolve posicao/tamanho/escala
#   frente   -> traz a janela do PDV+ para frente (restaura se estiver minimizada)
#   ocr      -> fotografa a JANELA do PDV+ (mesmo coberta; reserva: a tela) e le os textos (OCR do Windows)
#   clicar   -> clique esquerdo em x,y (pixels da tela)
#   teclas   -> lista de teclas: enter, esc, back, ctrl+a, ctrl+s, 0..9
#   texto    -> digita texto (unicode)
#   gancho   -> leitor em modo teclado: bipada com o foco fora do quiosque vai para o quiosque ({"evento":"codigo"})
# Nada aqui le ou grava o banco do PDV+: so tela, teclado e mouse, como um operador.
param([string]$Processos = "pdv_mais")
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Drawing

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
public static class AliberTela {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr depois, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool f);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h, ref POINT p);
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern uint MapVirtualKey(uint c, uint t);
  [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint n, INPUT[] i, int size);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public UNIAO u; }
  [StructLayout(LayoutKind.Explicit)] public struct UNIAO { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr extra; }

  static void Enviar(INPUT[] a) { SendInput((uint)a.Length, a, Marshal.SizeOf(typeof(INPUT))); }

  public static void Clicar(int x, int y) {
    SetCursorPos(x, y);
    System.Threading.Thread.Sleep(30);
    INPUT[] a = new INPUT[2];
    a[0].type = 0; a[0].u.mi.dwFlags = 0x0002;   // botao esquerdo desce
    a[1].type = 0; a[1].u.mi.dwFlags = 0x0004;   // sobe
    Enviar(a);
  }

  public static void Tecla(ushort vk, bool desce) {
    INPUT[] a = new INPUT[1];
    a[0].type = 1;
    a[0].u.ki.wVk = vk;
    a[0].u.ki.wScan = (ushort)MapVirtualKey(vk, 0);
    a[0].u.ki.dwFlags = desce ? 0u : 0x0002u;
    Enviar(a);
  }

  // Ctrl/Shift "presos" (para baixo sem ninguem apertando) viram atalho com a proxima tecla: Ctrl+Esc abre o
  // Iniciar do Windows (teste de 09/12). Antes de digitar, solta o que estiver preso.
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vk);
  public static string SoltarModificadores() {
    string soltou = "";
    foreach (ushort vk in new ushort[] { 0xA2, 0xA3, 0xA0, 0xA1, 0x11, 0x10 }) {
      if ((GetAsyncKeyState(vk) & 0x8000) != 0) { Tecla(vk, false); soltou += vk.ToString("X2") + " "; }
    }
    return soltou.Trim();
  }

  public static void Unicode(string s) {
    foreach (char ch in s) {
      INPUT[] a = new INPUT[2];
      a[0].type = 1; a[0].u.ki.wScan = ch; a[0].u.ki.dwFlags = 0x0004;
      a[1].type = 1; a[1].u.ki.wScan = ch; a[1].u.ki.dwFlags = 0x0004 | 0x0002;
      Enviar(a);
      System.Threading.Thread.Sleep(6);
    }
  }

  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] public static extern void SwitchToThisWindow(IntPtr h, bool alt);

  // Traz uma janela para frente. 1o jeito (sem simular teclas): restaura se estiver minimizada e anexa a entrada do
  // teclado da janela da frente (AttachThreadInput). Se OUTRO programa estiver na frente o Windows bloqueia a troca
  // (trava de primeiro plano): so ai, como reserva, um toque no Alt libera (tecnica conhecida). Sem
  // SwitchToThisWindow (efeito de Alt+Tab) e sem maximizar o PDV+ (tirados em 09/12: suspeitos de minimizar o
  // quiosque e fechar o PDV+). Teste de 09/12: sem o Alt de reserva, o robo nao tirava o foco da janela do Claude.
  public static bool Frente(IntPtr h) {
    if (IsIconic(h)) { ShowWindow(h, 9); System.Threading.Thread.Sleep(250); }
    if (Trazer(h)) return true;
    keybd_event(0x12, 0, 0, UIntPtr.Zero);
    keybd_event(0x12, 0, 2, UIntPtr.Zero);
    return Trazer(h);
  }

  static bool Trazer(IntPtr h) {
    IntPtr f = GetForegroundWindow();
    uint pid;
    uint t1 = GetWindowThreadProcessId(f, out pid);
    uint t2 = GetCurrentThreadId();
    bool anexou = false;
    if (t1 != 0 && t1 != t2) anexou = AttachThreadInput(t2, t1, true);
    BringWindowToTop(h);
    SetForegroundWindow(h);
    if (anexou) AttachThreadInput(t2, t1, false);
    System.Threading.Thread.Sleep(80);
    return EstaNaFrente(h);
  }

  // na frente = a janela em foco é do mesmo processo do PDV+ (o PDV+ pode ter mais de uma janela)
  // ---- clique por MENSAGEM direto na janela do Flutter (não passa pelo quiosque, não move o mouse) ----
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr pai, EnumProc cb, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, System.Text.StringBuilder sb, int n);
  [DllImport("user32.dll")] public static extern bool ScreenToClient(IntPtr h, ref POINT p);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);

  public static IntPtr VistaFlutter(IntPtr principal) {
    IntPtr achado = IntPtr.Zero;
    EnumChildWindows(principal, delegate (IntPtr h, IntPtr l) {
      System.Text.StringBuilder sb = new System.Text.StringBuilder(128);
      GetClassName(h, sb, 128);
      if (sb.ToString() == "FLUTTERVIEW") { achado = h; return false; }
      return true;
    }, IntPtr.Zero);
    return achado == IntPtr.Zero ? principal : achado;
  }

  public static string ClicarMensagem(IntPtr principal, int x, int y) {
    IntPtr alvo = VistaFlutter(principal);
    POINT p = new POINT(); p.X = x; p.Y = y;
    ScreenToClient(alvo, ref p);
    IntPtr pos = (IntPtr)(((p.Y & 0xFFFF) << 16) | (p.X & 0xFFFF));
    PostMessage(alvo, 0x0200, IntPtr.Zero, pos);          // WM_MOUSEMOVE
    System.Threading.Thread.Sleep(12);
    PostMessage(alvo, 0x0201, (IntPtr)1, pos);            // WM_LBUTTONDOWN (MK_LBUTTON)
    System.Threading.Thread.Sleep(28);
    PostMessage(alvo, 0x0202, IntPtr.Zero, pos);          // WM_LBUTTONUP
    System.Text.StringBuilder sb = new System.Text.StringBuilder(128);
    GetClassName(alvo, sb, 128);
    return sb.ToString();
  }

  // ---- teclas por MENSAGEM direto na janela do Flutter (reserva quando o SendInput nao chega) ----
  public static void TeclaMensagem(IntPtr principal, ushort vk, char ch) {
    IntPtr alvo = VistaFlutter(principal);
    uint sc = MapVirtualKey(vk, 0);
    IntPtr desce = (IntPtr)(1 | (sc << 16));
    IntPtr sobe = (IntPtr)unchecked((int)(1 | (sc << 16) | (1u << 30) | (1u << 31)));
    PostMessage(alvo, 0x0100, (IntPtr)vk, desce);                    // WM_KEYDOWN
    if (ch != '\0') PostMessage(alvo, 0x0102, (IntPtr)ch, desce);    // WM_CHAR
    System.Threading.Thread.Sleep(25);
    PostMessage(alvo, 0x0101, (IntPtr)vk, sobe);                      // WM_KEYUP
    System.Threading.Thread.Sleep(40);
  }

  // ---- quem esta com o teclado agora (diagnostico) ----
  [StructLayout(LayoutKind.Sequential)] public struct GUITHREADINFO { public int cbSize, flags; public IntPtr hwndActive, hwndFocus, hwndCapture, hwndMenuOwner, hwndMoveSize, hwndCaret; public RECT rcCaret; }
  [DllImport("user32.dll")] public static extern bool GetGUIThreadInfo(uint t, ref GUITHREADINFO g);
  public static string Classe(IntPtr h) { if (h == IntPtr.Zero) return ""; System.Text.StringBuilder sb = new System.Text.StringBuilder(128); GetClassName(h, sb, 128); return sb.ToString(); }
  public static string QuemTemTeclado() {
    GUITHREADINFO g = new GUITHREADINFO(); g.cbSize = Marshal.SizeOf(typeof(GUITHREADINFO));
    IntPtr f = GetForegroundWindow(); uint pid; uint t = GetWindowThreadProcessId(f, out pid);
    string foco = GetGUIThreadInfo(t, ref g) ? Classe(g.hwndFocus) : "?";
    string nome = ""; try { nome = System.Diagnostics.Process.GetProcessById((int)pid).ProcessName; } catch {}
    return "frente=" + nome + "/" + Classe(f) + " foco=" + foco;
  }

  // ---- PDV+ aberto como administrador? (o Windows bloqueia clique/tecla de programa sem admin: UIPI) ----
  [DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(uint acesso, bool herdar, uint pid);
  [DllImport("kernel32.dll")] public static extern IntPtr GetCurrentProcess();
  [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h);
  [DllImport("advapi32.dll")] public static extern bool OpenProcessToken(IntPtr p, uint acesso, out IntPtr t);
  [DllImport("advapi32.dll")] public static extern bool GetTokenInformation(IntPtr t, int classe, out int valor, int tam, out int ret);
  static bool TokenElevado(IntPtr proc) {
    IntPtr t; if (!OpenProcessToken(proc, 0x0008, out t)) return false;
    int v = 0, r; bool ok = GetTokenInformation(t, 20, out v, 4, out r);   // 20 = TokenElevation
    CloseHandle(t); return ok && v != 0;
  }
  public static bool EuElevado() { return TokenElevado(GetCurrentProcess()); }
  public static bool JanelaElevada(IntPtr h) {
    uint pid; GetWindowThreadProcessId(h, out pid);
    IntPtr p = OpenProcess(0x1000, false, pid);   // PROCESS_QUERY_LIMITED_INFORMATION
    if (p == IntPtr.Zero) return false;
    bool e = TokenElevado(p); CloseHandle(p); return e;
  }

  public static bool EstaNaFrente(IntPtr h) {
    IntPtr f = GetForegroundWindow();
    if (f == h) return true;
    uint a, b;
    GetWindowThreadProcessId(f, out a);
    GetWindowThreadProcessId(h, out b);
    return a != 0 && a == b;
  }
}

// GANCHO DE TECLADO (leitor em modo teclado). Com o quiosque NA TELA e o foco em OUTRO programa (o PDV+ durante o
// lançamento do robô, ou foco perdido), as teclas FÍSICAS de caractere e o Enter não chegam nesse programa: ficam
// aqui e, se vieram rápidas como as de um leitor, viram {"evento":"codigo"} para o quiosque (Galpão 10/12: as
// bipadas iam para a busca de comandas do PDV+). Passam sempre: teclas do robô (SendInput = injetadas), atalhos
// com Ctrl/Alt/Win, Shift, setas e F1-F12, e tudo quando o quiosque está escondido (modo técnico) ou o foco está
// no próprio programa (quiosque/painel).
public static class AliberGancho {
  delegate IntPtr Proc(int n, IntPtr w, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] struct KB { public uint vk; public uint scan; public uint flags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct MSG { public IntPtr hwnd; public uint msg; public IntPtr w; public IntPtr l; public uint time; public int x; public int y; }
  [DllImport("user32.dll", SetLastError = true)] static extern IntPtr SetWindowsHookEx(int id, Proc fn, IntPtr mod, uint tid);
  [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr h, int n, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern int GetMessage(out MSG m, IntPtr h, uint a, uint b);
  [DllImport("kernel32.dll")] static extern IntPtr GetModuleHandle(string nome);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);
  [DllImport("user32.dll")] static extern short GetKeyState(int vk);

  static Proc fn = Gancho;                    // referência fixa: o coletor de lixo não pode levar o delegate
  static IntPtr gancho = IntPtr.Zero;
  static Thread linha = null;
  static string erro = null;
  public static volatile IntPtr Quiosque = IntPtr.Zero;   // janela do quiosque; Zero = desligado
  public static volatile uint PidQuiosque = 0;            // processo do quiosque (o painel é do mesmo processo)
  public static volatile int Seguradas = 0;               // teclas seguradas desde que o ajudante abriu
  public static volatile int Codigos = 0;                 // códigos mandados para o quiosque
  public static int MaxIntervaloMs = 80;                  // leitor: ~5-30 ms entre teclas; pessoa: bem mais
  public static volatile int Cortados = 0;                // bipadas descartadas porque o começo foi para o quiosque
  public static string UltimoCortado = null;              // o pedaço descartado (vai para o registro)
  static readonly StringBuilder buf = new StringBuilder();
  static uint ultima = 0;
  static uint ultimaPassada = 0;                          // última tecla de caractere que foi para o quiosque
  static bool passouAlguma = false;
  static bool cortada = false;

  /** Instala o gancho numa linha própria com laço de mensagens (obrigatório no WH_KEYBOARD_LL). */
  public static string Iniciar() {
    if (linha != null) return gancho != IntPtr.Zero ? "ok" : (erro ?? "sem resposta");
    ManualResetEvent pronto = new ManualResetEvent(false);
    linha = new Thread(delegate () {
      gancho = SetWindowsHookEx(13, fn, GetModuleHandle(null), 0);
      if (gancho == IntPtr.Zero) erro = "SetWindowsHookEx falhou (" + Marshal.GetLastWin32Error() + ")";
      pronto.Set();
      if (gancho == IntPtr.Zero) return;
      MSG m;
      while (GetMessage(out m, IntPtr.Zero, 0, 0) > 0) { }
    });
    linha.IsBackground = true;
    linha.Start();
    pronto.WaitOne(3000);
    return gancho != IntPtr.Zero ? "ok" : (erro ?? "sem resposta");
  }

  static char Caractere(uint vk) {
    if (vk >= 0x30 && vk <= 0x39) return (char)('0' + (vk - 0x30));
    if (vk >= 0x60 && vk <= 0x69) return (char)('0' + (vk - 0x60));          // teclado numérico
    if (vk >= 0x41 && vk <= 0x5A) {
      bool maiuscula = ((GetAsyncKeyState(0x10) & 0x8000) != 0) ^ ((GetKeyState(0x14) & 1) != 0);
      return (char)((maiuscula ? 'A' : 'a') + (vk - 0x41));
    }
    switch (vk) { case 0xBD: case 0x6D: return '-'; case 0xBE: case 0x6E: return '.'; case 0xBF: case 0x6F: return '/'; case 0x20: return ' '; }
    return '\0';
  }

  static bool Apertada(int vk) { return (GetAsyncKeyState(vk) & 0x8000) != 0; }

  /**
   * A decisão, sem Windows (dá para testar): true = segurar a tecla (não chega no outro programa).
   * Segura só tecla física de caractere/Enter, com o quiosque na tela, o foco fora dele e sem Ctrl/Alt/Win.
   * Junta as teclas que vêm rápidas (leitor); no Enter devolve o código no parâmetro codigo. Pausa > MaxIntervaloMs
   * entre teclas = pessoa digitando: a tecla é segurada do mesmo jeito, mas não vira código.
   */
  public static bool Decidir(bool fisica, bool quiosqueNaTela, bool focoNoQuiosque, bool atalho, uint vk, char c, bool descendo, uint tempo, out string codigo) {
    codigo = null;
    if (!fisica || !quiosqueNaTela || atalho) return false;
    bool enter = vk == 0x0D;
    if (!enter && c == '\0') return false;
    lock (buf) {
      // Troca de foco NO MEIO de uma bipada (0.3.2: o robô lança com o quiosque funcionando por cima):
      // 1) a bipada começou segurada aqui e o foco voltou para o quiosque: termina AQUI (senão o quiosque recebia
      //    só o fim: "016" virava "6" = comanda errada);
      // 2) o começo foi para o quiosque e o resto veio para cá: o resto é descartado (o quiosque também descarta o
      //    começo sem Enter) e o cliente bipa de novo.
      if (focoNoQuiosque) {
        bool continua = buf.Length > 0 && unchecked(tempo - ultima) <= (uint)MaxIntervaloMs;
        if (!continua) { if (descendo) { ultimaPassada = tempo; passouAlguma = true; } return false; }
      }
      if (descendo) {
        if (buf.Length > 0 && unchecked(tempo - ultima) > (uint)MaxIntervaloMs) { buf.Length = 0; cortada = false; }
        if (buf.Length == 0) cortada = passouAlguma && unchecked(tempo - ultimaPassada) <= (uint)MaxIntervaloMs;
        ultima = tempo;
        if (enter) {
          string cod = buf.ToString(); buf.Length = 0;
          if (cod.Length > 0) { if (cortada) { Cortados++; UltimoCortado = cod; } else codigo = cod; }
          cortada = false;
        }
        else if (buf.Length < 64) buf.Append(c);
      }
    }
    return true;
  }

  static IntPtr Gancho(int n, IntPtr w, IntPtr l) {
    try {
      IntPtr q = Quiosque;
      if (n >= 0 && q != IntPtr.Zero) {
        KB k = (KB)Marshal.PtrToStructure(l, typeof(KB));
        if ((k.flags & 0x10) == 0) {                                           // física (as do robô são injetadas)
          bool naTela = AliberTela.IsWindowVisible(q) && !AliberTela.IsIconic(q);
          uint pid;
          AliberTela.GetWindowThreadProcessId(AliberTela.GetForegroundWindow(), out pid);
          bool atalho = Apertada(0x11) || Apertada(0x12) || Apertada(0x5B) || Apertada(0x5C);
          long msg = w.ToInt64();
          bool descendo = msg == 0x100 || msg == 0x104;
          string codigo;
          int cortadosAntes = Cortados;
          if (Decidir(true, naTela, pid == PidQuiosque, atalho, k.vk, k.vk == 0x0D ? '\0' : Caractere(k.vk), descendo, k.time, out codigo)) {
            if (descendo) Seguradas++;
            if (codigo != null) Avisar(codigo);
            if (Cortados != cortadosAntes) Avisar(UltimoCortado, "cortada");
            return (IntPtr)1;                                                   // segura: não chega no outro programa
          }
        }
      }
    } catch { }
    return CallNextHookEx(gancho, n, w, l);
  }

  static void Avisar(string cod) { Avisar(cod, "codigo"); }

  static void Avisar(string cod, string evento) {
    if (evento == "codigo") Codigos++;
    string s = "{\"evento\":\"" + evento + "\",\"texto\":\"" + (cod ?? "").Replace("\\", "").Replace("\"", "") + "\"}";
    // fora do gancho (que precisa responder rápido); Console.Out é sincronizado: não mistura com as respostas
    ThreadPool.QueueUserWorkItem(delegate (object o) { try { Console.Out.WriteLine(s); Console.Out.Flush(); } catch { } });
  }
}
"@

[void][AliberTela]::SetProcessDPIAware()

# ---------- OCR do Windows (Windows.Media.Ocr) ----------
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
$null = [Windows.Storage.FileAccessMode, Windows.Storage, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.IRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Media.Ocr.OcrResult, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics, ContentType = WindowsRuntime]
$script:asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq "AsTask" -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  })[0]
function Esperar($op, [Type]$tipo) {
  $t = $script:asTask.MakeGenericMethod($tipo).Invoke($null, @($op))
  [void]$t.Wait(-1)
  return $t.Result
}
$script:motor = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
$script:arqOcr = Join-Path $env:TEMP "aliber-autopesagem-ocr.png"
$script:ocrMemoria = $true   # le a foto direto da memoria (rapido); vira $false se nao funcionar neste computador
$script:ultimaVia = ""

# Foto do CONTEUDO da janela do PDV+ (PrintWindow): sai certa mesmo com outra janela por cima (quiosque, aviso do
# Servidor da Loja, o proprio Claude no PC de teste). No PC do Galpao (09/12) a foto da TELA pegou outra janela
# por cima do PDV+ e o robo se perdeu. Se a foto da janela vier vazia (algumas placas de video), usa a da tela.
$script:fotoModo = "janela"
function Foto-Janela($hwnd, $i) {
  $bmp = New-Object System.Drawing.Bitmap $i.w, $i.h, ([System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
  if ($script:fotoModo -eq "janela") {
    $ok = $false
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $hdc = $g.GetHdc()
    try { $ok = [AliberTela]::PrintWindow($hwnd, $hdc, 3) } catch {}   # 3 = PW_CLIENTONLY | PW_RENDERFULLCONTENT
    $g.ReleaseHdc($hdc); $g.Dispose()
    if ($ok -and -not (Foto-Vazia $bmp)) { $script:ultimaFoto = "janela"; return $bmp }
  }
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($i.x, $i.y, 0, 0, $bmp.Size)
  $g.Dispose()
  $script:ultimaFoto = "tela"
  return $bmp
}
# foto toda de uma cor so (preta/transparente) = PrintWindow nao funcionou nessa janela
function Foto-Vazia($bmp) {
  $c0 = $bmp.GetPixel([int]($bmp.Width / 2), [int]($bmp.Height / 2)).ToArgb()
  for ($k = 1; $k -lt 12; $k++) {
    for ($m = 1; $m -lt 12; $m++) {
      if ($bmp.GetPixel([int]($bmp.Width * $k / 12), [int]($bmp.Height * $m / 12)).ToArgb() -ne $c0) { return $false }
    }
  }
  return $true
}

function Ler-Tela($hwnd, $i, $reg, $escala) {
  if ($null -eq $script:motor) { throw "O OCR do Windows nao esta disponivel neste computador." }
  # regiao (opcional, pixels da janela): le so um pedaco (bem mais rapido) para as conferencias do robo
  $x0 = 0; $y0 = 0; $w = [int]$i.w; $h = [int]$i.h
  if ($null -ne $reg) {
    $x0 = [math]::Max(0, [int]$reg.x); $y0 = [math]::Max(0, [int]$reg.y)
    $w = [math]::Min([int]$reg.w, [int]$i.w - $x0); $h = [math]::Min([int]$reg.h, [int]$i.h - $y0)
    if ($w -lt 20 -or $h -lt 10) { $x0 = 0; $y0 = 0; $w = [int]$i.w; $h = [int]$i.h }
  }
  $x = [int]$i.x + $x0; $y = [int]$i.y + $y0
  # foto ampliada 1,5x (era 2x: 4x mais pixels e bem mais lento; o texto do PDV+ continua legivel para o OCR)
  $f = 1.5
  if ($null -ne $escala -and [double]$escala -ge 1) { $f = [double]$escala }   # o robo pede 2x se 1,5x nao reconheceu a tela
  $foto = Foto-Janela $hwnd $i
  $gw = [int]($w * $f); $gh = [int]($h * $f)
  $grande = New-Object System.Drawing.Bitmap $gw, $gh, ([System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
  $g = [System.Drawing.Graphics]::FromImage($grande)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBilinear
  $g.DrawImage($foto, (New-Object System.Drawing.Rectangle 0, 0, $gw, $gh), (New-Object System.Drawing.Rectangle $x0, $y0, $w, $h), [System.Drawing.GraphicsUnit]::Pixel)
  $g.Dispose(); $foto.Dispose()
  # na memoria (BMP), sem gravar/ler PNG do disco; reserva: o arquivo temporario de antes
  $res = $null
  $falhouMem = $false
  if ($script:ocrMemoria) {
    try {
      $ms = New-Object System.IO.MemoryStream
      $grande.Save($ms, [System.Drawing.Imaging.ImageFormat]::Bmp)
      $ms.Position = 0
      $ras = [System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($ms)
      $dec = Esperar ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($ras)) ([Windows.Graphics.Imaging.BitmapDecoder])
      $sb = Esperar ($dec.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
      $res = Esperar ($script:motor.RecognizeAsync($sb)) ([Windows.Media.Ocr.OcrResult])
      $ms.Dispose()
      $script:ultimaVia = "mem"
    } catch { $res = $null; $falhouMem = $true }
  }
  if ($null -eq $res) {
    $grande.Save($script:arqOcr, [System.Drawing.Imaging.ImageFormat]::Png)
    $arq = Esperar ([Windows.Storage.StorageFile]::GetFileFromPathAsync($script:arqOcr)) ([Windows.Storage.StorageFile])
    $fluxo = Esperar ($arq.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
    try {
      $dec = Esperar ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($fluxo)) ([Windows.Graphics.Imaging.BitmapDecoder])
      $sb = Esperar ($dec.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
      $res = Esperar ($script:motor.RecognizeAsync($sb)) ([Windows.Media.Ocr.OcrResult])
    } finally { $fluxo.Dispose() }
    # a memoria falhou e o arquivo funcionou: neste computador fica so no arquivo (nao perde tempo tentando de novo)
    if ($falhouMem) { $script:ocrMemoria = $false }
    $script:ultimaVia = "png"
  }
  $grande.Dispose()
  $linhas = New-Object System.Collections.ArrayList
  foreach ($l in $res.Lines) {
    $pal = New-Object System.Collections.ArrayList
    foreach ($p in $l.Words) {
      $r = $p.BoundingRect
      [void]$pal.Add([ordered]@{ t = $p.Text; x = [int]($x + $r.X / $f); y = [int]($y + $r.Y / $f); w = [int]($r.Width / $f); h = [int]($r.Height / $f) })
    }
    [void]$linhas.Add([ordered]@{ t = $l.Text; p = $pal })
  }
  return $linhas
}

# ---------- janela do PDV+ ----------
$script:pdvProc = $null
function Achar-Janela {
  foreach ($nome in $Processos.Split(",")) {
    $ps = Get-Process -Name $nome.Trim() -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero }
    foreach ($p in $ps) {
      # guarda o processo (com a alca aberta) para saber o codigo de saida se ele fechar
      if ($null -eq $script:pdvProc -or $script:pdvProc.Id -ne $p.Id) { $script:pdvProc = $p; try { [void]$p.Handle } catch {} }
      return $p.MainWindowHandle
    }
  }
  return [IntPtr]::Zero
}

# Mensagem quando nao acha a janela do PDV+: fechou (com codigo), sem janela, ou nunca esteve aberto.
function Sem-Pdv {
  $p = $script:pdvProc
  if ($null -ne $p) {
    $saiu = $false
    try { $p.Refresh(); $saiu = $p.HasExited } catch {}
    if ($saiu) {
      $c = $null; try { $c = $p.ExitCode } catch {}
      $quando = ""; try { $quando = $p.ExitTime.ToString("HH:mm:ss") } catch {}
      $tipo = if ($null -eq $c) { "codigo desconhecido" } elseif ($c -eq 0) { "codigo 0 = fechamento normal (alguem ou algo mandou fechar)" } else { "codigo $c (0x{0:X8}) = o PDV+ travou/caiu" -f $c }
      return "O PDV+ fechou as $quando ($tipo)."
    }
    return "O PDV+ esta rodando mas sem janela visivel."
  }
  return "O PDV+ nao esta aberto."
}

function Info-Janela($h) {
  $r = New-Object AliberTela+RECT
  [void][AliberTela]::GetClientRect($h, [ref]$r)
  $pt = New-Object AliberTela+POINT
  [void][AliberTela]::ClientToScreen($h, [ref]$pt)
  $dpi = 96
  try { $dpi = [AliberTela]::GetDpiForWindow($h) } catch {}
  $elev = $false; $eu = $false
  try { $elev = [AliberTela]::JanelaElevada($h); $eu = [AliberTela]::EuElevado() } catch {}
  return [ordered]@{ ok = $true; x = $pt.X; y = $pt.Y; w = $r.R; h = $r.B; escala = [math]::Round($dpi / 96.0, 3);
    minimizada = [AliberTela]::IsIconic($h); naFrente = [AliberTela]::EstaNaFrente($h); elevado = $elev; euElevado = $eu }
}

$VK = @{ enter = 0x0D; esc = 0x1B; back = 0x08; tab = 0x09; ctrl = 0x11; a = 0x41; s = 0x53 }
function Apertar([string]$t) {
  $partes = $t.ToLower().Split("+")
  $mods = @(); $tecla = $partes[-1]
  if ($partes.Count -gt 1) { $mods = $partes[0..($partes.Count - 2)] }
  foreach ($m in $mods) { [AliberTela]::Tecla([uint16]$VK[$m], $true) }
  if ($tecla -match '^[0-9]$') { $vk = 0x30 + [int]$tecla } else { $vk = $VK[$tecla] }
  if ($null -eq $vk) { throw "Tecla desconhecida: $t" }
  [AliberTela]::Tecla([uint16]$vk, $true); Start-Sleep -Milliseconds 8; [AliberTela]::Tecla([uint16]$vk, $false)
  [array]::Reverse($mods)
  foreach ($m in $mods) { [AliberTela]::Tecla([uint16]$VK[$m], $false) }
  Start-Sleep -Milliseconds 22
}

function Responder($obj) { [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress -Depth 8)); [Console]::Out.Flush() }

Responder ([ordered]@{ pronto = $true; ocr = ($null -ne $script:motor) })

while ($true) {
  $linha = [Console]::In.ReadLine()
  if ($null -eq $linha) { break }
  if ($linha.Trim() -eq "") { continue }
  $id = $null
  try {
    $c = $linha | ConvertFrom-Json
    $id = $c.id
    $h = Achar-Janela
    switch ($c.cmd) {
      "janela" {
        if ($h -eq [IntPtr]::Zero) { Responder ([ordered]@{ id = $id; ok = $false; erro = (Sem-Pdv) }) }
        else { $i = Info-Janela $h; $i.id = $id; Responder $i }
      }
      "frente" {
        if ($h -eq [IntPtr]::Zero) { throw (Sem-Pdv) }
        for ($i = 0; $i -lt 3 -and -not [AliberTela]::EstaNaFrente($h); $i++) { [void][AliberTela]::Frente($h); Start-Sleep -Milliseconds 150 }
        Responder ([ordered]@{ id = $id; ok = [AliberTela]::EstaNaFrente($h) })
      }
      "ocr" {
        if ($h -eq [IntPtr]::Zero) { throw (Sem-Pdv) }
        $i = Info-Janela $h
        if ($i.minimizada -or $i.w -lt 100) { throw "A janela do PDV+ esta minimizada." }
        # @(...) = sempre lista: o PowerShell "desembrulha" o retorno de funcao (1 linha de texto virava objeto e
        # 0 linhas virava null; ex.: tela "Carregando atendimento" -> "object is not iterable" no robo, 09/12)
        $l = @(Ler-Tela $h $i $c.regiao $c.escala)
        Responder ([ordered]@{ id = $id; ok = $true; janela = $i; linhas = $l; foto = $script:ultimaFoto; via = $script:ultimaVia; parcial = ($null -ne $c.regiao) })
      }
      "focar" {
        $alvo = [IntPtr]([long]$c.hwnd)
        $ok = $false
        for ($i = 0; $i -lt 3 -and -not $ok; $i++) { $ok = [AliberTela]::Frente($alvo); if (-not $ok) { Start-Sleep -Milliseconds 200 } }
        Responder ([ordered]@{ id = $id; ok = $ok })
      }
      "foto" {
        if ($h -eq [IntPtr]::Zero) { throw (Sem-Pdv) }
        $i = Info-Janela $h
        if ($i.minimizada -or $i.w -lt 100) { throw "A janela do PDV+ esta minimizada." }
        $bmp = Foto-Janela $h $i
        $bmp.Save([string]$c.caminho, [System.Drawing.Imaging.ImageFormat]::Png)
        $bmp.Dispose()
        Responder ([ordered]@{ id = $id; ok = $true; caminho = [string]$c.caminho })
      }
      "clicar" {
        if ($h -eq [IntPtr]::Zero) { throw (Sem-Pdv) }
        if ($c.modo -eq "real") {
          # clique de mouse de verdade (precisa que nada esteja por cima do PDV+ no ponto do clique)
          if (-not [AliberTela]::EstaNaFrente($h)) { [void][AliberTela]::Frente($h); Start-Sleep -Milliseconds 250 }
          if (-not [AliberTela]::EstaNaFrente($h)) { throw "O PDV+ saiu da frente antes do clique." }
          [AliberTela]::Clicar([int]$c.x, [int]$c.y); $classe = "real"
        } else {
          $classe = [AliberTela]::ClicarMensagem($h, [int]$c.x, [int]$c.y)
        }
        Start-Sleep -Milliseconds 40
        Responder ([ordered]@{ id = $id; ok = $true; alvo = $classe })
      }
      "teclas" {
        if ($h -eq [IntPtr]::Zero) { throw (Sem-Pdv) }
        if (-not [AliberTela]::EstaNaFrente($h)) { [void][AliberTela]::Frente($h); Start-Sleep -Milliseconds 250 }
        if (-not [AliberTela]::EstaNaFrente($h)) { throw "O PDV+ saiu da frente antes de digitar." }
        $soltou = [AliberTela]::SoltarModificadores()
        foreach ($t in $c.lista) { Apertar ([string]$t) }
        Responder ([ordered]@{ id = $id; ok = $true; soltou = $soltou })
      }
      "teclasmsg" {
        if ($h -eq [IntPtr]::Zero) { throw (Sem-Pdv) }
        $alvoMsg = [AliberTela]::VistaFlutter($h)
        foreach ($t in $c.lista) {
          $k = ([string]$t).ToLower()
          # digito: so WM_CHAR. Com WM_KEYDOWN junto, o PDV+ 20.6.0 recebia o digito 2 vezes ("1" virou "11",
          # foto de 10/12 13:47): o laco de mensagens do Flutter (TranslateMessage) cria outro WM_CHAR do KEYDOWN.
          if ($k -match '^[0-9]$') { [void][AliberTela]::PostMessage($alvoMsg, 0x0102, [IntPtr][int][char]$k, [IntPtr]1); Start-Sleep -Milliseconds 40 }
          elseif ($k -eq "back") { [AliberTela]::TeclaMensagem($h, [uint16]0x08, [char]8) }
          elseif ($k -eq "enter") { [AliberTela]::TeclaMensagem($h, [uint16]0x0D, [char]13) }
          else { throw "Tecla por mensagem nao suportada: $t" }
        }
        Responder ([ordered]@{ id = $id; ok = $true })
      }
      "textomsg" {
        if ($h -eq [IntPtr]::Zero) { throw (Sem-Pdv) }
        $alvo = [AliberTela]::VistaFlutter($h)
        foreach ($ch in ([string]$c.t).ToCharArray()) { [void][AliberTela]::PostMessage($alvo, 0x0102, [IntPtr][int]$ch, [IntPtr]1); Start-Sleep -Milliseconds 20 }
        Responder ([ordered]@{ id = $id; ok = $true })
      }
      "cliques" {
        if ($h -eq [IntPtr]::Zero) { throw (Sem-Pdv) }
        $intervalo = 70; if ($c.intervalo) { $intervalo = [int]$c.intervalo }
        foreach ($pt in $c.lista) { [void][AliberTela]::ClicarMensagem($h, [int]$pt.x, [int]$pt.y); Start-Sleep -Milliseconds $intervalo }
        Responder ([ordered]@{ id = $id; ok = $true })
      }
      "topo" {
        # quiosque de volta para o topo das janelas "sempre por cima" (acima da barra de tarefas), sem ativar,
        # sem mover e sem mudar o tamanho: HWND_TOPMOST + SWP_NOSIZE|SWP_NOMOVE|SWP_NOACTIVATE
        $alvo = [IntPtr]([long]$c.hwnd)
        $ok = [AliberTela]::SetWindowPos($alvo, [IntPtr](-1), 0, 0, 0, 0, 0x0013)
        Responder ([ordered]@{ id = $id; ok = $ok })
      }
      "gancho" {
        # leitor em modo teclado: bipada com o foco fora do quiosque vai para o quiosque, nunca para o PDV+
        # (ver AliberGancho). ligado=false ou sem hwnd = deixa todas as teclas passarem.
        $estado = [AliberGancho]::Iniciar()
        $q = [IntPtr]::Zero
        $p = [uint32]0
        if ($c.ligado -and $c.hwnd -and $c.hwnd -ne "0") {
          $q = [IntPtr]([long]$c.hwnd)
          [void][AliberTela]::GetWindowThreadProcessId($q, [ref]$p)
        }
        [AliberGancho]::PidQuiosque = $p
        [AliberGancho]::Quiosque = $q
        Responder ([ordered]@{ id = $id; ok = ($estado -eq "ok"); gancho = $estado; ligado = ($q -ne [IntPtr]::Zero); pid = $p; seguradas = [AliberGancho]::Seguradas; codigos = [AliberGancho]::Codigos; cortados = [AliberGancho]::Cortados })
      }
      "teclado" {
        Responder ([ordered]@{ id = $id; ok = $true; quem = [AliberTela]::QuemTemTeclado() })
      }
      "texto" {
        if ($h -eq [IntPtr]::Zero) { throw (Sem-Pdv) }
        if (-not [AliberTela]::EstaNaFrente($h)) { [void][AliberTela]::Frente($h); Start-Sleep -Milliseconds 250 }
        if (-not [AliberTela]::EstaNaFrente($h)) { throw "O PDV+ saiu da frente antes de digitar." }
        [void][AliberTela]::SoltarModificadores()
        [AliberTela]::Unicode([string]$c.t); Start-Sleep -Milliseconds 30
        Responder ([ordered]@{ id = $id; ok = $true })
      }
      default { throw "Comando desconhecido: $($c.cmd)" }
    }
  } catch {
    Responder ([ordered]@{ id = $id; ok = $false; erro = $_.Exception.Message })
  }
}
