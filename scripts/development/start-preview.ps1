param([switch]$NoBrowser)

$ErrorActionPreference = 'Stop'
$previewRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$previewUrl = 'http://127.0.0.1:4187/'

function Test-Preview([int]$port) {
    try {
        if ($port -eq 4188) {
            $session = Invoke-RestMethod -Uri 'http://127.0.0.1:4188/api/session' -TimeoutSec 2
            return ($session.PSObject.Properties.Name -contains 'user')
        }
        $page = Invoke-WebRequest -Uri $previewUrl -UseBasicParsing -TimeoutSec 2
        return $page.Content.Contains('/@vite/client')
    } catch { return $false }
}

function Start-PreviewService([int]$port, [string[]]$arguments) {
    if (Test-Preview $port) { return }
    if (Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue) {
        throw "$port 端口已被占用，请检查该服务。"
    }
    $run = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
    $outLog = Join-Path $previewLogs "$port-$run.out.log"
    $errLog = Join-Path $previewLogs "$port-$run.err.log"
    Start-Process -FilePath $previewNode -ArgumentList $arguments -WorkingDirectory $env:TEMP -WindowStyle Hidden -RedirectStandardOutput $outLog -RedirectStandardError $errLog | Out-Null
    for ($attempt = 0; $attempt -lt 30; $attempt++) {
        if (Test-Preview $port) { return }
        Start-Sleep -Milliseconds 400
    }
    throw "$port 服务启动失败。日志在 $errLog"
}

try {
    $previewNode = (Get-Command node -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
    $previewLogs = Join-Path $env:TEMP 'rd-center-preview'
    [System.IO.Directory]::CreateDirectory($previewLogs) | Out-Null
    $previewScript = Join-Path $previewRoot 'server\index.mjs'
    $viteScript = Join-Path $previewRoot 'node_modules\vite\bin\vite.js'
    if (-not (Test-Path -LiteralPath $viteScript)) { throw '缺少前端依赖，请在项目目录运行 npm install。' }
    $previousKey = $env:DEEPSEEK_API_KEY
    try {
        $keyFile = Join-Path $env:LOCALAPPDATA 'rd-center-preview\deepseek.key.dpapi'
        if (-not $previousKey -and (Test-Path -LiteralPath $keyFile)) {
            $key = Get-Content -LiteralPath $keyFile -Encoding utf8 | ConvertTo-SecureString
            try { $env:DEEPSEEK_API_KEY = [System.Net.NetworkCredential]::new('', $key).Password }
            finally { $key.Dispose() }
        }
        Start-PreviewService 4188 @('--watch', ('"' + $previewScript + '"'))
    } finally {
        $env:DEEPSEEK_API_KEY = $previousKey
    }
    Start-PreviewService 4187 @(('"' + $viteScript + '"'), ('"' + $previewRoot + '"'), '--host', '127.0.0.1', '--port', '4187', '--strictPort')
    Write-Output "研发中心管理平台已就绪 $previewUrl"
    if (-not $NoBrowser) {
        $previewBrowser = New-Object System.Diagnostics.ProcessStartInfo
        $previewBrowser.FileName = $previewUrl
        $previewBrowser.UseShellExecute = $true
        [System.Diagnostics.Process]::Start($previewBrowser) | Out-Null
    }
    exit 0
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
}
