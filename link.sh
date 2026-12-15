#!/usr/bin/env bash
# Prints the competition's public links.
L=$(grep -rhoE '^hasad\.[a-z0-9.-]+' /opt/*/deploy/Caddyfile* 2>/dev/null | head -1)
G=$(sed -n 's/.*"grader": *"\([^"]*\)".*/\1/p' /var/lib/hasad/keys.json)
echo
echo "رابط المسابقة:  https://$L"
echo "رابط المصححين:  https://$L/g/$G"
echo
