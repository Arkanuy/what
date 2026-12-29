Set-Location 'C:\Bypass_Growshit'
$log = 'rs.log'
"before=" + ((Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -like '*app.js*' } | Measure-Object).Count) | Out-File -Encoding utf8 $log

Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -like '*app.js*' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force }

Start-Sleep 3
Start-Process node -ArgumentList 'app.js' -WorkingDirectory 'C:\Bypass_Growshit' `
  -RedirectStandardOutput 'C:\Setup\app_out.log' -RedirectStandardError 'C:\Setup\app_err.log' -WindowStyle Hidden
Start-Sleep 12

try {
  $r = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:3000/login' -TimeoutSec 10
  "login=" + $r.StatusCode | Out-File -Append -Encoding utf8 $log
} catch {
  "login=ERR " + $_.Exception.Message | Out-File -Append -Encoding utf8 $log
}
