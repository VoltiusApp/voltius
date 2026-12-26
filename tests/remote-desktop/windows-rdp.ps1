$ErrorActionPreference = 'Stop'
$ts = 'HKLM:\System\CurrentControlSet\Control\Terminal Server'
Set-ItemProperty -Path $ts -Name fDenyTSConnections -Value 0
Set-Service -Name TermService -StartupType Manual
Set-ItemProperty -Path "$ts\WinStations\RDP-Tcp" -Name UserAuthentication -Value 1
Set-ItemProperty -Path "$ts\WinStations\RDP-Tcp" -Name SecurityLayer -Value 2
Restart-Service -Name TermService -Force
Start-Sleep -Seconds 5
$pw = 'Vt1!' + [guid]::NewGuid().ToString('N')
Write-Output "::add-mask::$pw"
New-LocalUser -Name voltius -Password (ConvertTo-SecureString $pw -AsPlainText -Force) -PasswordNeverExpires | Out-Null
Add-LocalGroupMember -Group 'Remote Desktop Users' -Member voltius
Add-LocalGroupMember -Group 'Administrators' -Member voltius
@(
  'VOLTIUS_RDP_TEST_ADDR=127.0.0.1:3389'
  'VOLTIUS_RDP_TEST_USER=voltius'
  "VOLTIUS_RDP_TEST_PASSWORD=$pw"
  'VOLTIUS_RDP_TEST_SECURITY=nla'
) | Add-Content -Path $env:GITHUB_ENV
