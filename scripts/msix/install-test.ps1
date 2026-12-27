# Signs a package with a certificate made here and now, trusts it on this machine and installs it.
# For a machine that is thrown away, or a test computer: whoever trusts a certificate trusts all that
# is signed with it. (On GitHub it never leaves the machine.) Needs an administrator.
#
#   powershell -File scripts/msix/install-test.ps1 -Package <file.msix> -Publisher "CN=..."
#
# The publisher has to be the one in the manifest. Writes the family name of the package.
param([Parameter(Mandatory)][string]$Package, [Parameter(Mandatory)][string]$Publisher)
$ErrorActionPreference = 'Stop'

$cert = New-SelfSignedCertificate -Type Custom -Subject $Publisher -KeyUsage DigitalSignature `
  -FriendlyName 'VibeTranslate test, may be deleted' -CertStoreLocation 'Cert:\CurrentUser\My' `
  -NotAfter (Get-Date).AddDays(2) `
  -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.3', '2.5.29.19={text}')
$public = Join-Path ([IO.Path]::GetTempPath()) 'vibetranslate-test.cer'
Export-Certificate -Cert $cert -FilePath $public | Out-Null
Import-Certificate -FilePath $public -CertStoreLocation 'Cert:\LocalMachine\TrustedPeople' | Out-Null

$signtool = Get-ChildItem 'C:\Program Files (x86)\Windows Kits\10\bin\10.*\x64\signtool.exe' |
  Sort-Object { [version]$_.Directory.Parent.Name } | Select-Object -Last 1
& $signtool.FullName sign /fd SHA256 /sha1 $cert.Thumbprint $Package | Out-Host
if ($LASTEXITCODE -ne 0) { throw 'signtool' }

Add-AppxPackage -Path $Package
$installed = Get-AppxPackage | Where-Object { $_.Publisher -eq $Publisher } | Select-Object -Last 1
if (-not $installed) { throw 'the package is not there' }
$installed | Format-List Name, Version, PackageFamilyName, InstallLocation, Status | Out-Host
$installed.PackageFamilyName
