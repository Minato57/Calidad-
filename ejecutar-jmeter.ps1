param(
    [int]$Usuarios = 50,
    [int]$RampUp = 10,
    [int]$Loops = 3,
    [string]$JmeterBin = "jmeter"
)

$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

# 1. Verificar que el Backend esté encendido en http://localhost:3000/
try {
    $resp = Invoke-WebRequest -Uri "http://localhost:3000/" -UseBasicParsing -TimeoutSec 3
    if ($resp.StatusCode -ne 200) {
        throw "Status inesperado: $($resp.StatusCode)"
    }
    Write-Host "[OK] Backend respondiendo en http://localhost:3000/" -ForegroundColor Green
} catch {
    Write-Host "[ERROR] El Backend no responde en http://localhost:3000/. Inícialo primero (cd Backend && npm run dev)." -ForegroundColor Red
    exit 1
}

# 2. Localizar ejecutable de JMeter
$cmd = Get-Command $JmeterBin -ErrorAction SilentlyContinue
if ($cmd) {
    $jmeterExe = $cmd.Source
} else {
    $candidatos = @(
        "C:\apache-jmeter*\bin\jmeter.bat",
        "C:\jmeter*\bin\jmeter.bat",
        "C:\Program Files\apache-jmeter*\bin\jmeter.bat",
        "$env:USERPROFILE\Downloads\apache-jmeter*\bin\jmeter.bat",
        "$env:USERPROFILE\Desktop\apache-jmeter*\bin\jmeter.bat"
    )
    $encontrado = $candidatos | ForEach-Object { Get-Item $_ -ErrorAction SilentlyContinue } | Select-Object -First 1
    if (-not $encontrado) {
        Write-Host "[ERROR] No se encontró JMeter en PATH ni en rutas comunes." -ForegroundColor Red
        Write-Host "Descarga Apache JMeter (ZIP), descomprímelo en C:\apache-jmeter-5.6.3 o pasa -JmeterBin 'ruta\a\jmeter.bat'." -ForegroundColor Yellow
        exit 1
    }
    $jmeterExe = $encontrado.FullName
}

Write-Host "[INFO] Usando JMeter: $jmeterExe" -ForegroundColor Cyan

# 3. Limpiar resultados anteriores
if (Test-Path "resultados_jmeter.jtl") { Remove-Item "resultados_jmeter.jtl" -Force }
if (Test-Path "reporte_jmeter_html") { Remove-Item "reporte_jmeter_html" -Recurse -Force }

# 4. Ejecutar prueba en modo CLI (non-GUI) y generar HTML Dashboard Report
Write-Host "[INFO] Ejecutando carga: $Usuarios usuarios concurrentes, ramp-up ${RampUp}s, $Loops iteraciones..." -ForegroundColor Cyan
& $jmeterExe -n -t "pruebas_carga_jmeter.jmx" `
    "-JUSUARIOS=$Usuarios" `
    "-JRAMP_UP=$RampUp" `
    "-JLOOPS=$Loops" `
    -l "resultados_jmeter.jtl" `
    -e -o "reporte_jmeter_html"

if ($LASTEXITCODE -ne 0) {
    Write-Host "[ERROR] JMeter finalizó con código $LASTEXITCODE." -ForegroundColor Red
    exit $LASTEXITCODE
}

$indexHtml = Join-Path $PSScriptRoot "reporte_jmeter_html\index.html"
Write-Host ""
Write-Host "[EXITO] Reporte HTML Dashboard generado en:" -ForegroundColor Green
Write-Host "  $indexHtml" -ForegroundColor White
