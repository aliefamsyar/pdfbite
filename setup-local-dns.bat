@echo off
:: Adds 127.0.0.1 pdfbite.local to Windows hosts file (100% Free Local DNS)
:: Right-click -> "Run as administrator"

net session >nul 2>&1
if %errorlevel% neq 0 (
  echo Requesting Administrator privilege to update Windows hosts file...
  powershell -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)

set HOSTS=%SystemRoot%\System32\drivers\etc\hosts
findstr /i /c:"pdfbite.local" "%HOSTS%" >nul 2>&1
if %errorlevel% equ 0 (
  echo [OK] pdfbite.local is already configured in %HOSTS%
) else (
  echo.>> "%HOSTS%"
  echo 127.0.0.1 pdfbite.local>> "%HOSTS%"
  echo [OK] Added "127.0.0.1 pdfbite.local" to %HOSTS%
)

ipconfig /flushdns >nul
echo.
echo Done! Now double-click start-pdfbite-dns.bat to open http://pdfbite.local
pause
