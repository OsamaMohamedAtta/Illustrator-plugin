@echo off
rem Installs (or updates) FabricNest for the current user.
set "SRC=%~dp0..\extension"
set "DEST=%APPDATA%\Adobe\CEP\extensions\com.fabricnest.panel"
if not exist "%SRC%\CSXS\manifest.xml" (
  echo Unzip the whole download first, then run this file again.
  pause
  exit /b 1
)
if exist "%DEST%" rmdir /s /q "%DEST%"
xcopy "%SRC%" "%DEST%\" /e /i /q /y
if errorlevel 1 (
  echo Copying failed. Close Illustrator and try again.
  pause
  exit /b 1
)
rem Test builds are unsigned: Adobe apps load them only with this developer setting on.
for %%v in (10 11 12 13) do reg add "HKCU\Software\Adobe\CSXS.%%v" /v PlayerDebugMode /t REG_SZ /d 1 /f >nul
echo FabricNest is installed. Restart Illustrator, then open Window ^> Extensions ^> FabricNest.
pause
