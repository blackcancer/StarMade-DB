#!/usr/bin/env bash
# Build and test only against locally supplied dependencies. Never touches the server.
set -euo pipefail
cd "$(dirname "$0")"
game=$(realpath "${1:?Pass the StarMade directory}")
jacoco=$(realpath "${2:?Pass the directory containing JaCoCo 0.8.13 agent.jar and cli.jar}")
consumer="$PWD/verify.mjs"
out="$PWD/../reports/signals"
mkdir -p "$out"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cp="$game/StarMade.jar:$game/lib/*"
javac --release 11 -proc:none -g -cp "$cp" -d "$work/classes" Signals.java
jar cf "$work/signals.jar" -C "$work/classes" . mod.json
cp="$jacoco/mock/*:$cp"
javac --release 11 -proc:none -cp "$work/signals.jar:$cp" -d "$work/check" VerifySignals.java
cd "$work"
java -ea "-javaagent:$jacoco/mock/mockito-core-5.18.0.jar" -cp "check:signals.jar:$cp" "-javaagent:$jacoco/agent.jar=includes=net.initsysrev.db.Signals*" net.initsysrev.db.VerifySignals signals.jar "$consumer"
java -jar "$jacoco/cli.jar" report jacoco.exec --classfiles classes --csv "$out/coverage.csv" --xml "$out/coverage.xml"
cat "$out/coverage.csv"
awk -F, 'NR>1 && ($6!=0 || $8!=0) {exit 1} END {if(NR<5)exit 1}' "$out/coverage.csv"
cp signals.jar "$out/"
