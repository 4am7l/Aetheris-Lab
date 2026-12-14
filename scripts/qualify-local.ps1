param([switch]$Workplace)
$ErrorActionPreference = 'Stop'
Push-Location (Join-Path $PSScriptRoot '..')
try {
    if ($env:AETHERIS_LOCAL_GEMINI_KEY) { throw 'Start in a clean PowerShell session.' }
    $key = Read-Host 'Temporary Gemini Free test key' -AsSecureString
    try {
        if ($key.Length -eq 0) { throw 'Empty key' }
        $env:AETHERIS_LOCAL_GEMINI_KEY = [System.Net.NetworkCredential]::new('', $key).Password
        $env:AETHERIS_LIVE_TEST = '1'
        $env:AETHERIS_MEASURE_TEST = '1'
        $env:AETHERIS_DEMO_CASE = if ($Workplace) { 'ethanol-workplace' } else { 'default' }
        node node_modules/vitest/vitest.mjs run --disableConsoleIntercept src/autonomous.test.ts -t 'publishes only'
        if ($LASTEXITCODE -ne 0) { throw 'Live qualification did not pass. Inspect the local trace.' }
    } finally {
        Remove-Item Env:AETHERIS_LOCAL_GEMINI_KEY, Env:AETHERIS_LIVE_TEST, Env:AETHERIS_MEASURE_TEST, Env:AETHERIS_DEMO_CASE -ErrorAction SilentlyContinue
        $key.Dispose()
    }
} finally {
    Pop-Location
}
