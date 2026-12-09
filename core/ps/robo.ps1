# Aliber Autopesagem - ajudante do robo na tela do PDV+ (Windows PowerShell 5.1).
# Fica aberto recebendo um comando JSON por linha e respondendo um JSON por linha.
#   janela   -> acha a janela do PDV+ (processo pdv_mais) e devolve posicao/tamanho/escala
#   frente   -> traz a janela do PDV+ para frente (restaura se estiver minimizada)
#   ocr      -> fotografa a janela do PDV+ e le os textos (OCR do Windows), com a posicao de cada palavra
#   clicar   -> clique esquerdo em x,y (pixels da tela)
#   teclas   -> lista de teclas: enter, esc, back, ctrl+a, ctrl+s, 0..9
#   texto    -> digita texto (unicode)
# Nada aqui le ou grava o banco do PDV+: so tela, teclado e mouse, como um operador.
param([string]$Processos = "pdv_mais")
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Drawing

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class AliberTela {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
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
    System.Threading.Thread.Sleep(60);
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

  public static void Unicode(string s) {
    foreach (char ch in s) {
      INPUT[] a = new INPUT[2];
      a[0].type = 1; a[0].u.ki.wScan = ch; a[0].u.ki.dwFlags = 0x0004;
      a[1].type = 1; a[1].u.ki.wScan = ch; a[1].u.ki.dwFlags = 0x0004 | 0x0002;
      Enviar(a);
      System.Threading.Thread.Sleep(20);
    }
  }

  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] public static extern void SwitchToThisWindow(IntPtr h, bool alt);

  public static bool Frente(IntPtr h) {
    if (IsIconic(h)) ShowWindow(h, 9); else ShowWindow(h, 5);
    // O Windows só deixa um programa em segundo plano trazer outra janela para frente depois de uma tecla:
    // um toque no Alt destrava (tecnica conhecida; o Alt sozinho nao faz nada no PDV+)
    keybd_event(0x12, 0, 0, UIntPtr.Zero);
    keybd_event(0x12, 0, 2, UIntPtr.Zero);
    IntPtr f = GetForegroundWindow();
    uint pid;
    uint t1 = GetWindowThreadProcessId(f, out pid);
    uint t2 = GetCurrentThreadId();
    if (t1 != t2) AttachThreadInput(t2, t1, true);
    BringWindowToTop(h);
    bool ok = SetForegroundWindow(h);
    if (t1 != t2) AttachThreadInput(t2, t1, false);
    if (!EstaNaFrente(h)) { SwitchToThisWindow(h, true); System.Threading.Thread.Sleep(150); }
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
    System.Threading.Thread.Sleep(40);
    PostMessage(alvo, 0x0201, (IntPtr)1, pos);            // WM_LBUTTONDOWN (MK_LBUTTON)
    System.Threading.Thread.Sleep(60);
    PostMessage(alvo, 0x0202, IntPtr.Zero, pos);          // WM_LBUTTONUP
    System.Text.StringBuilder sb = new System.Text.StringBuilder(128);
    GetClassName(alvo, sb, 128);
    return sb.ToString();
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

function Ler-Tela([int]$x, [int]$y, [int]$w, [int]$h) {
  if ($null -eq $script:motor) { throw "O OCR do Windows nao esta disponivel neste computador." }
  # foto ampliada 2x: o OCR acerta muito mais em letra pequena
  $f = 2
  $foto = New-Object System.Drawing.Bitmap $w, $h
  $g = [System.Drawing.Graphics]::FromImage($foto)
  $g.CopyFromScreen($x, $y, 0, 0, $foto.Size)
  $g.Dispose()
  $grande = New-Object System.Drawing.Bitmap ($w * $f), ($h * $f)
  $g = [System.Drawing.Graphics]::FromImage($grande)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.DrawImage($foto, 0, 0, ($w * $f), ($h * $f))
  $g.Dispose(); $foto.Dispose()
  $grande.Save($script:arqOcr, [System.Drawing.Imaging.ImageFormat]::Png)
  $grande.Dispose()
  $arq = Esperar ([Windows.Storage.StorageFile]::GetFileFromPathAsync($script:arqOcr)) ([Windows.Storage.StorageFile])
  $fluxo = Esperar ($arq.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  try {
    $dec = Esperar ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($fluxo)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $sb = Esperar ($dec.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $res = Esperar ($script:motor.RecognizeAsync($sb)) ([Windows.Media.Ocr.OcrResult])
  } finally { $fluxo.Dispose() }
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
function Achar-Janela {
  foreach ($nome in $Processos.Split(",")) {
    $ps = Get-Process -Name $nome.Trim() -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero }
    foreach ($p in $ps) { return $p.MainWindowHandle }
  }
  return [IntPtr]::Zero
}

function Info-Janela($h) {
  $r = New-Object AliberTela+RECT
  [void][AliberTela]::GetClientRect($h, [ref]$r)
  $pt = New-Object AliberTela+POINT
  [void][AliberTela]::ClientToScreen($h, [ref]$pt)
  $dpi = 96
  try { $dpi = [AliberTela]::GetDpiForWindow($h) } catch {}
  return [ordered]@{ ok = $true; x = $pt.X; y = $pt.Y; w = $r.R; h = $r.B; escala = [math]::Round($dpi / 96.0, 3);
    minimizada = [AliberTela]::IsIconic($h); naFrente = [AliberTela]::EstaNaFrente($h) }
}

$VK = @{ enter = 0x0D; esc = 0x1B; back = 0x08; tab = 0x09; ctrl = 0x11; a = 0x41; s = 0x53 }
function Apertar([string]$t) {
  $partes = $t.ToLower().Split("+")
  $mods = @(); $tecla = $partes[-1]
  if ($partes.Count -gt 1) { $mods = $partes[0..($partes.Count - 2)] }
  foreach ($m in $mods) { [AliberTela]::Tecla([uint16]$VK[$m], $true) }
  if ($tecla -match '^[0-9]$') { $vk = 0x30 + [int]$tecla } else { $vk = $VK[$tecla] }
  if ($null -eq $vk) { throw "Tecla desconhecida: $t" }
  [AliberTela]::Tecla([uint16]$vk, $true); Start-Sleep -Milliseconds 25; [AliberTela]::Tecla([uint16]$vk, $false)
  [array]::Reverse($mods)
  foreach ($m in $mods) { [AliberTela]::Tecla([uint16]$VK[$m], $false) }
  Start-Sleep -Milliseconds 60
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
        if ($h -eq [IntPtr]::Zero) { Responder ([ordered]@{ id = $id; ok = $false; erro = "O PDV+ nao esta aberto." }) }
        else { $i = Info-Janela $h; $i.id = $id; Responder $i }
      }
      "frente" {
        if ($h -eq [IntPtr]::Zero) { throw "O PDV+ nao esta aberto." }
        for ($i = 0; $i -lt 3 -and -not [AliberTela]::EstaNaFrente($h); $i++) { [void][AliberTela]::Frente($h); Start-Sleep -Milliseconds 300 }
        Responder ([ordered]@{ id = $id; ok = [AliberTela]::EstaNaFrente($h) })
      }
      "ocr" {
        if ($h -eq [IntPtr]::Zero) { throw "O PDV+ nao esta aberto." }
        $i = Info-Janela $h
        if ($i.minimizada -or $i.w -lt 100) { throw "A janela do PDV+ esta minimizada." }
        $l = Ler-Tela $i.x $i.y $i.w $i.h
        Responder ([ordered]@{ id = $id; ok = $true; janela = $i; linhas = $l })
      }
      "focar" {
        $alvo = [IntPtr]([long]$c.hwnd)
        $ok = $false
        for ($i = 0; $i -lt 3 -and -not $ok; $i++) { $ok = [AliberTela]::Frente($alvo); if (-not $ok) { Start-Sleep -Milliseconds 200 } }
        Responder ([ordered]@{ id = $id; ok = $ok })
      }
      "foto" {
        if ($h -eq [IntPtr]::Zero) { throw "O PDV+ nao esta aberto." }
        $i = Info-Janela $h
        if ($i.minimizada -or $i.w -lt 100) { throw "A janela do PDV+ esta minimizada." }
        $bmp = New-Object System.Drawing.Bitmap $i.w, $i.h
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        $g.CopyFromScreen($i.x, $i.y, 0, 0, $bmp.Size)
        $g.Dispose()
        $bmp.Save([string]$c.caminho, [System.Drawing.Imaging.ImageFormat]::Png)
        $bmp.Dispose()
        Responder ([ordered]@{ id = $id; ok = $true; caminho = [string]$c.caminho })
      }
      "clicar" {
        if ($h -eq [IntPtr]::Zero) { throw "O PDV+ nao esta aberto." }
        if ($c.modo -eq "real") {
          # clique de mouse de verdade (precisa que nada esteja por cima do PDV+ no ponto do clique)
          if (-not [AliberTela]::EstaNaFrente($h)) { throw "O PDV+ saiu da frente antes do clique." }
          [AliberTela]::Clicar([int]$c.x, [int]$c.y); $classe = "real"
        } else {
          $classe = [AliberTela]::ClicarMensagem($h, [int]$c.x, [int]$c.y)
        }
        Start-Sleep -Milliseconds 150
        Responder ([ordered]@{ id = $id; ok = $true; alvo = $classe })
      }
      "teclas" {
        if (-not [AliberTela]::EstaNaFrente($h)) { throw "O PDV+ saiu da frente antes de digitar." }
        foreach ($t in $c.lista) { Apertar ([string]$t) }
        Responder ([ordered]@{ id = $id; ok = $true })
      }
      "texto" {
        if (-not [AliberTela]::EstaNaFrente($h)) { throw "O PDV+ saiu da frente antes de digitar." }
        [AliberTela]::Unicode([string]$c.t); Start-Sleep -Milliseconds 80
        Responder ([ordered]@{ id = $id; ok = $true })
      }
      default { throw "Comando desconhecido: $($c.cmd)" }
    }
  } catch {
    Responder ([ordered]@{ id = $id; ok = $false; erro = $_.Exception.Message })
  }
}
