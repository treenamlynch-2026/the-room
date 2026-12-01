@echo off
rem The Room - start button. Starts the server if it is off, then opens the Room.
rem Add "quiet" (used by the Windows startup copy) to start without opening the browser.
cd /d "%~dp0"
powershell -NoProfile -Command "try{Invoke-RestMethod http://127.0.0.1:3000/api/health -TimeoutSec 2 | Out-Null; exit 0}catch{exit 1}"
if %errorlevel%==0 goto open
echo Starting The Room...
if not exist "node_modules" call npm install
if not exist ".next\BUILD_ID" call npm run build
start "The Room server" /min cmd /c "npm start >> room.log 2>&1"
powershell -NoProfile -Command "for($i=0;$i -lt 60;$i++){Start-Sleep -Milliseconds 500; try{Invoke-RestMethod http://127.0.0.1:3000/api/health -TimeoutSec 2 | Out-Null; exit 0}catch{}}; exit 1"
if not %errorlevel%==0 (
  echo The Room did not start. Open room.log in this folder to see why.
  pause
  exit /b 1
)
:open
if /i "%~1"=="quiet" exit /b 0
start "" http://127.0.0.1:3000
