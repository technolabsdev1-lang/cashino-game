$zipPath = "cpanel_php_build.zip"
if (Test-Path $zipPath) {
    Remove-Item $zipPath -Force
}
$exclude = @(
    "cpanel_php_build.zip",
    "cpanel_allpanel777_build.zip",
    "create_zip.ps1",
    "create_php_zip.ps1",
    "server.js",
    "app.js",
    "package.json"
)
$items = Get-ChildItem -Path . | Where-Object { $exclude -notcontains $_.Name }
Compress-Archive -Path $items -DestinationPath $zipPath -Force
Write-Host "PHP ZIP created successfully: $((Get-Item $zipPath).Length) bytes"
