@echo off
rem Removes FabricNest. The PlayerDebugMode setting stays, as other panels may need it.
rmdir /s /q "%APPDATA%\Adobe\CEP\extensions\com.fabricnest.panel"
echo FabricNest was removed. Restart Illustrator.
pause
