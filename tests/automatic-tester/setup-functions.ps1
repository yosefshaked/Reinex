$ErrorActionPreference = 'Stop'
$apiDir = (Resolve-Path (Join-Path $PSScriptRoot '../../api')).Path
$settings = Get-Item (Join-Path $apiDir 'local.settings.json')
$localHostUrl = 'http://127.0.0.1:7071'
$listener = Get-NetTCPConnection -LocalPort 7071 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1

if ($listener) {
    $server = Get-Process -Id $listener.OwningProcess
    if ($server.ProcessName -ne 'func') { throw 'Port 7071 belongs to another application.' }
    # Confirm the host is serving THIS checkout before restarting it.
    $nonce = [guid]::NewGuid().ToString()
    $name = ".tester-$nonce.txt"
    $marker = Join-Path $apiDir $name
    try {
        [IO.File]::WriteAllText($marker, $nonce)
        $reply = Invoke-WebRequest "$localHostUrl/admin/vfs/$name" -UseBasicParsing -TimeoutSec 5
        if ($reply.Content -ne $nonce) { throw 'Functions is serving another checkout.' }
    } finally {
        Remove-Item -LiteralPath $marker -ErrorAction SilentlyContinue
    }
    if ($server.StartTime.ToUniversalTime() -ge $settings.LastWriteTimeUtc) { exit 0 }
    Write-Host 'Restarting local Functions to load updated tester settings.'
    $server.Kill()
    if (-not $server.WaitForExit(10000)) { throw 'Local Functions did not stop.' }
}

if (-not (Test-Path (Join-Path $apiDir 'node_modules'))) {
    Push-Location $apiDir
    try { npm.cmd ci; if ($LASTEXITCODE) { throw 'API dependency installation failed.' } }
    finally { Pop-Location }
}
$func = Get-Command func.exe,func.cmd -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $func) { throw 'Azure Functions Core Tools is required to start the local API.' }
Start-Process -FilePath $func.Source -ArgumentList 'start','--port','7071' -WorkingDirectory $apiDir -WindowStyle Hidden
for ($attempt = 0; $attempt -lt 60; $attempt++) {
    try {
        $status = Invoke-RestMethod "$localHostUrl/admin/host/status" -TimeoutSec 2
        if ($status.state -eq 'Running') { exit 0 }
    } catch { }
    Start-Sleep -Seconds 1
}
throw 'Local Functions did not become ready on port 7071.'
