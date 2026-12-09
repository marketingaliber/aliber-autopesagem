# Aliber Autopesagem - leitura da balanca (e do leitor de codigo em modo serial) pela porta serial (usa o .NET do proprio Windows).
# Saida (uma linha por evento):
#   OPEN            porta aberta
#   D:<base64>      bytes recebidos da balanca
#   ERR:<mensagem>  erro (o programa principal tenta de novo)
param(
  [string]$Porta = "COM1",
  [int]$Baud = 9600,
  [int]$DataBits = 8,
  [string]$Paridade = "None",
  [string]$StopBits = "One",
  [int]$Enq = 1,
  [int]$IntervaloMs = 300
)
$ErrorActionPreference = "Stop"
try {
  $sp = New-Object System.IO.Ports.SerialPort $Porta, $Baud, ([System.IO.Ports.Parity]$Paridade), $DataBits, ([System.IO.Ports.StopBits]$StopBits)
  $sp.ReadTimeout = 200
  $sp.WriteTimeout = 500
  $sp.DtrEnable = $true
  $sp.RtsEnable = $true
  $sp.Open()
} catch {
  [Console]::Out.WriteLine("ERR:Nao foi possivel abrir a porta $Porta ($($_.Exception.Message))")
  [Console]::Out.Flush()
  exit 2
}
[Console]::Out.WriteLine("OPEN")
[Console]::Out.Flush()
$enqByte = [byte[]](5)
# Batimento: com a balanca muda (prato vazio) este script nao escreve nada e, se o programa fechar, nunca
# perceberia: ficaria vivo segurando a porta COM (o programa reaberto nao conseguia abrir a porta).
# Escrevendo "." a cada ~2 s, o cano quebrado da erro e o script sai, soltando a porta.
$ultimaEscrita = [DateTime]::UtcNow
try {
  while ($true) {
    if ($Enq -eq 1) { $sp.Write($enqByte, 0, 1) }
    Start-Sleep -Milliseconds $IntervaloMs
    $n = $sp.BytesToRead
    if ($n -gt 0) {
      $buf = New-Object byte[] $n
      $lidos = $sp.Read($buf, 0, $n)
      [Console]::Out.WriteLine("D:" + [Convert]::ToBase64String($buf, 0, $lidos))
      [Console]::Out.Flush()
      $ultimaEscrita = [DateTime]::UtcNow
    } elseif (([DateTime]::UtcNow - $ultimaEscrita).TotalMilliseconds -ge 2000) {
      [Console]::Out.WriteLine(".")
      [Console]::Out.Flush()
      $ultimaEscrita = [DateTime]::UtcNow
    }
  }
} catch {
  [Console]::Out.WriteLine("ERR:Leitura interrompida ($($_.Exception.Message))")
  [Console]::Out.Flush()
} finally {
  try { $sp.Close() } catch {}
}
exit 1
