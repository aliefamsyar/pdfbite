@echo off
:: Launches PDFBite on Port 3405 (Zero npm, 100% Free)
cd /d C:\Users\amsya\pdfbite
start "" http://127.0.0.1:3405
where python >nul 2>&1
if %errorlevel% equ 0 (
  python serve.py 3405
) else (
  node server\index.js
)
