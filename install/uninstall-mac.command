#!/bin/bash
# Removes FabricNest. The PlayerDebugMode setting stays, as other panels may need it.
rm -rf "$HOME/Library/Application Support/Adobe/CEP/extensions/com.fabricnest.panel"
echo "FabricNest was removed. Restart Illustrator."
