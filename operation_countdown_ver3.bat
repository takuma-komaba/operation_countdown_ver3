@echo off
setlocal

set "SCRIPT_DIR=%~dp0"
for %%I in ("%SCRIPT_DIR%.") do set "BASE_DIR=%%~fI"
set "TARGET_FILE=%BASE_DIR%\operation_countdown_ver3.html"

if not exist "%TARGET_FILE%" (
  echo operation_countdown_ver3.html was not found.
  pause
  exit /b 1
)

set "CHROME_EXE="
for %%P in (
  "%ProgramFiles%\Google\Chrome\Application\chrome.exe"
  "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
  "%LocalAppData%\Google\Chrome\Application\chrome.exe"
) do (
  if exist %%~P (
    set "CHROME_EXE=%%~P"
    goto :launch
  )
)

echo Google Chrome was not found.
pause
exit /b 1

:launch
set "TARGET_URI=file:///%TARGET_FILE:\=/%"
start "" "%CHROME_EXE%" --app="%TARGET_URI%"
exit /b 0
