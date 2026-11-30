@echo off
:: Launches PDFBite on Port 80 for http://pdfbite.local (Zero npm, 100% Free)
cd /d C:\Users\amsya\pdfbite
start "" http://pdfbite.local
where python >nul 2>&1
if %errorlevel% equ 0 (
  python serve.py 80
) else (
  set PORT=80
  node server\index.js
)
