#!/usr/bin/env bash
# Prints the current public link of the competition.
L=$(journalctl -u hasad-tunnel --no-pager 2>/dev/null | grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' | tail -1)
G=$(sed -n 's/.*"grader": *"\([^"]*\)".*/\1/p' /var/lib/hasad/keys.json)
echo
echo "رابط المسابقة:  $L"
echo "رابط المصححين:  $L/g/$G"
echo
