$zipPath = "cpanel_allpanel777_build.zip"
if (Test-Path $zipPath) {
    Remove-Item $zipPath -Force
}
$items = Get-ChildItem -Path . -Exclude "cpanel_     _build.zip", "create_zip.ps1"
Compress-Archive -Path $items -DestinationPath $zipPath -Force
Write-Host "ZIP created successfully: $((Get-Item $zipPath).Length) bytes"
