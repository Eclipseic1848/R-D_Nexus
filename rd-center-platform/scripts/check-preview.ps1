$ErrorActionPreference = 'Stop'
$previewLauncher = Join-Path $PSScriptRoot 'start-preview.ps1'
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $previewLauncher -NoBrowser
if ($LASTEXITCODE -ne 0) { throw '首次启动检查失败' }
$previewFirst = Get-NetTCPConnection -State Listen -LocalPort 4187,4188 -ErrorAction Stop | Sort-Object LocalPort | ForEach-Object { $_.OwningProcess }
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $previewLauncher -NoBrowser
if ($LASTEXITCODE -ne 0) { throw '重复启动检查失败' }
$previewSecond = Get-NetTCPConnection -State Listen -LocalPort 4187,4188 -ErrorAction Stop | Sort-Object LocalPort | ForEach-Object { $_.OwningProcess }
if ($previewFirst.Count -ne 2 -or ($previewFirst -join ',') -ne ($previewSecond -join ',')) { throw '重复启动产生了不同的服务进程' }
$previewSession = Invoke-RestMethod -Uri 'http://127.0.0.1:4187/api/session' -TimeoutSec 5
$previewPage = Invoke-WebRequest -Uri 'http://127.0.0.1:4187/' -UseBasicParsing -TimeoutSec 5
if (-not ($previewSession.PSObject.Properties.Name -contains 'user') -or -not $previewPage.Content.Contains('/@vite/client')) { throw '热更新页面或会话接口异常' }
Write-Output '检查通过，热更新页面和会话接口可访问，重复启动复用两个服务。'
