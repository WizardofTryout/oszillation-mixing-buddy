---
trigger: always_on
---
# AGENTS.md - Workspace Rules: Oszillation Mixing Buddy

Verbindliche System-Richtlinien, Architektur-Regeln und Qualitätsschranken für das Projekt **Oszillation Mixing Buddy (Universal AI Co-Producer for DAWs)**.

---

## 🛑 NON-NEGOTIABLE LAW: ZERO-REGRESSION & CODE PRESERVATION (CRITICAL)

1. **Absolutes Verbot von Silent Stripping & Code-Zerstörung:**
   - Verändere oder vereinfache NIEMALS bestehenden, funktionierenden Code in Nachbarfunktionen, wenn dies nicht explizit in der Aufgabenstellung beauftragt wurde.
   - Entferne niemals funktionierende Sicherheitsprüfungen, Timeouts oder Guard-Klauseln.
2. **Physical Ground-Truth vor In-Memory-Flags:**
   - Ersetze NIEMALS physische UI- und Betriebssystem-Prüfungen (wie `AXCheckBox.value == 1` oder Menühaken-Abfragen) durch naive In-Memory-Variablen im RAM, da diese beim Start uninitialisiert oder asynchron sein können.
3. **Diff-Selbstkontrolle vor jedem Commit:**
   - Vor jedem Speichern und Committen MUSS `git diff` geprüft werden: Wurden Guards aufgeweicht, Logik gekürzt oder Nebenwirkungen erzeugt? Falls ja: Sofortiger Rollback!

---

## 🌐 DUAL-REPOSITORY GOVERNANCE & PUBLIC RELEASE WORKFLOW (CRITICAL)

Das Projekt wird strikt in einer **Dual-Repository-Architektur** geführt. Ein Vermischen der beiden Repositories ist strengstens untersagt.

```
┌─────────────────────────────────────────────────────────────────────────────────┐
│ PRIVATES UPSTREAM (origin)                                                      │
│ URL: https://github.com/WizardofTryout/Steinberg-Mixing-Buddy.git               │
│ • Täglicher Entwicklungs-Workspace (Sprints, Experimente, unzensierter Code)   │
│ • Interne Dokumentation, Research, Prompt-Architektur, Test-Logs               │
│ • Regelmäßiges Committen: git push origin main                                  │
└────────────────────────────────────────┬────────────────────────────────────────┘
                                         │
                        [ FILTER- & ORPHAN-EXPORT ]
                        ./scripts/publish-public-release.sh <VERSION>
                        • Strenges Zero-Leak Protokoll
                        • Bereinigung interner Docs & Secrets
                        • Orphan-Branch (Keine historische Git-Historie)
                                         │
                                         ▼
┌─────────────────────────────────────────────────────────────────────────────────┐
│ ÖFFENTLICHES SHOWCASE (public)                                                  │
│ URL: https://github.com/WizardofTryout/oszillation-mixing-buddy.git             │
│ • Repräsentatives Aushängeschild der Marke Oszillation Mixing Buddy             │
│ • Vollständiger, kompilierbarer Produktiv-Quellcode (Rust, Swift, JUCE, React) │
│ • High-End Showroom README mit Screenshots & PolyForm Noncommercial 1.0.0      │
│ • STRIKT VERBOTEN: Manuelle Direkt-Pushes ohne Export-Skript!                  │
└─────────────────────────────────────────────────────────────────────────────────┘
```

### 1. Wann wird auf das private Repo (`origin`) gepusht?
- **Immer und fortlaufend:** Jede abgeschlossene Teilaufgabe, jeder Bugfix und jeder Sprint-Schritt wird wie gewohnt auf `origin/main` committet und gepusht (`git add -A && git commit ... && git push origin main`).

### 2. Wann wird auf das öffentliche Repo (`public`) synchronisiert?
- **Ausschließlich bei stabilen Meilensteinen:**
  - Eine Synchronisation mit `public` erfolgt **nur dann**, wenn ein vollwertiger Versionssprung (z. B. `v0.7.0`, `v0.8.0`, `v0.9.0`, `v1.0.0`) erreicht ist.
  - **Checkliste vor der Veröffentlichung:**
    1. Monorepo Build (`pnpm -r run build`) und LOC-Prüfung (`./scripts/lint-loc.sh`) sind fehlerfrei grün.
    2. Desktop App ist kompiliert, im macOS-Bundle getestet und stabil mit `MixingBuddyDev` signiert.
    3. Alle Änderungen sind im privaten Zweig committet (`git status` ist sauber).
    4. Der User hat die Veröffentlichung im Chat ausdrücklich beauftragt.

### 3. Wie wird veröffentlicht? (Verbindlicher Export-Befehl)
- Es ist **STRIKT VERBOTEN**, jemals einen direkten `git push public ...` aus einem Entwicklungs-Branch auszuführen!
- Die Veröffentlichung erfolgt **ausschließlich** über das automatisierte Release-Skript:
  ```bash
  ./scripts/publish-public-release.sh <VERSION>
  # Beispiel: ./scripts/publish-public-release.sh v0.8.0
  ```
- **Das Skript garantiert:**
  - Erstellung eines sauberen Orphan-Branches ohne alte Commits oder gelöschte Dateien aus Sprint 1–4.
  - Ausschluss aller vertraulichen Verzeichnisse (`docs/chat_history/`, `research-features/`, `.env*`, lokale Logs).
  - Saubere Einbindung aller Produktiv-Assets (Code, `screenshots/`, `README.md`, `LICENSE`).

---

## 🌐 WEB-WORKFLOW & RELEASE-GOVERNANCE: HUMAN-IN-THE-LOOP (CRITICAL)

Für alle Arbeiten an der Webpräsenz (`web/` bzw. `https://github.com/WizardofTryout/oszillation-mixing-buddy-web` für `https://mixing.oszillation-studio.de/`) gelten unumstößliche Schranken:

1. **Striktes Human-in-the-Loop Test-Gate:**
   - Der AI-Agent führt **NIEMALS** autonome Browser-Tests (`browser_subagent`), Playwright- oder Puppeteer-Loops aus.
   - Alle visuellen, auditiven und funktionalen Anpassungen werden **ausschließlich vom menschlichen Nutzer (`MK`)** in der lokalen Entwicklungsumgebung (`http://localhost:3000` via Docker) getestet und bewertet.
   - Der Agent baut die Komponenten, aktualisiert den Container (`docker compose up -d`) und übergibt die Kontrolle direkt an den Nutzer.
2. **Striktes GitHub Release-Gate:**
   - Ein Push auf `main` im Web-Repository triggert sofort den Strato-Server-Webhook und deployt live auf die Domain.
   - Es ist **STRIKT VERBOTEN**, Änderungen autonom auf GitHub zu pushen oder zu mergen!
   - Ein Git-Commit & Push zur Veröffentlichung erfolgt **NUR DANN**, wenn der Nutzer im Chat ausdrücklich befiehlt:
     *„Bitte auf Github release“* oder *„Auf Github veröffentlichen“*.

---

## 🏛️ Die 4 System-Säulen & Architektur-Integrität (CRITICAL)

Das Monorepo ruht strikt auf vier voneinander getrennten Schichten. Code und Logik dürfen niemals willkürlich vermischt werden:

1. **Säule 1: Audio-Telemetrie („The Ear“)** (`plugins/meter-audio/`)
   - JUCE 8, C++20, CMake, ITU-R BS.1770-4 / EBU R128 Dual-Gate.
   - Streamt alle 33 ms (30 fps) Binär-/JSON-Frames an Port 48123.
   - Bit-transparent, Latenz $\le 0.1$ ms.
2. **Säule 2: Desktop Companion & IPC Hub** (`apps/desktop/`)
   - Tauri v2, Rust Backend (`src-tauri/`) + React/Tailwind Musiker-HUD (`src/`).
   - Verwaltet den **Acoustic Shock Shield** (Gehörschutz).
   - WebSocket/TCP-Server auf Port 48123.
3. **Säule 3: Native DAW-Bridges („The Hands“)** (`packages/daw-adapters/`)
   - Native Swift Mach-O Binary (`packages/daw-adapters/bin/logic-ax-bridge`).
   - Direkter Speicherzugriff via macOS `ApplicationServices` / `AXUIElement`.
   - **Absolutes Verbot von osascript/AppleScript-Umwegen!** Latenz $< 0,1$ ms.
4. **Säule 4: MCP-Server & AI-Gateway („The Brain“)** (`packages/mcp-server/` & `packages/ai-engine/`)
   - Model Context Protocol (Spec 2026 / stdio & SSE Port 48124), Node.js/TS.
   - Exponiert die 7 Kern-Tools (`mcp__propose_mix_adjustment`, `mcp__execute_mix_adjustment`, etc.).
   - Verwaltet den persistenten Plugin Vault (`~/.mixing-buddy/plugins/`).

---

## 📐 Adaptive Modularity & Elastic LOC Governance (CRITICAL)

Das Projekt folgt dem graph-gestützten **2-Zonen-Modell** (`./scripts/lint-loc.sh`), um sowohl unkontrollierte Monolithen als auch schädliche Mikro-Zersplitterung (Premature Fragmentation) dauerhaft zu verhindern:

1. **Das 2-Zonen-Modell (Soft 3.000 / Hard 4.500):**
   - **Zone 1 – Standard-Module (≤ 3.000 LOC):** Zielkorridor für alle Komponenten, Controller, Adapter, Audio-DSP-Klassen und Rust-Submodule. Status: Grün.
   - **Zone 2 – Elastischer Orchestrator-Korridor (3.001 – 4.500 LOC):** Vorbehalten für deklarierte State-Orchestratoren und Event-Hubs (`App.tsx`, `lib.rs`), bei denen eine künstliche Aufspaltung den Lebenszyklus zerreißen würde. Solche Dateien tragen in den ersten 10 Zeilen eine Ausnahmemarkierung:
     `// @loc-exemption: <Begründung>`
     *Exit-Code: 0 (Grün / Informative Meldung).*
   - **Zone 3 – Absolute Monolithen-Schranke (> 4.500 LOC):** Roter Stopp-Fehler (*Exit-Code: 1*). Gilt unerbittlich für das gesamte Repository.

2. **Absolutes Verbot von Code-Quetschen & Silent Stripping:**
   - Es ist **STRIKT VERBOTEN**, Skripte oder Hacks auszuführen, die Leerzeilen entfernen, Kommentare löschen, Fehlerbehandlungen eindampfen oder Sicherheits-Guards streichen, um krampfhaft unter Zeilengrenzen zu landen.

3. **Verbot von künstlicher Mikro-Zersplitterung (Premature Fragmentation):**
   - Es ist verboten, künstliche 30-Zeilen-Hilfsdateien für Trivialcode zu erzeugen, die den React-Lebenszyklus oder State-Zusammenhang zerreißen, nur um Zeilenkosmetik zu betreiben.
   - Eine modulare Aufteilung erfolgt **inhalts- und graph-gestützt**:
     * Wenn `find_large_functions_tool` Monster-Funktionen (> 150 Zeilen) identifiziert.
     * Wenn `get_architecture_overview_tool` High-Coupling-Warnungen oder Domänen-Vermischungen meldet.
     * Wenn eine logische Teilkomponente (wie Modals, Dialoge, Scopes) autark isoliert werden kann.

4. **Erhaltungs-Garantie:**
   - Jede funktionierende Funktion, jede Sicherheitsabfrage und jede Fehlerbehandlung bleibt beim modularen Splitten zu 100 % erhalten.

---

## 🧠 GitNexus Code Intelligence & Guardrails (CRITICAL)

Das Projekt ist durch GitNexus indiziert (Container `gitnexus-server` auf Docker Desktop).

1. **Impact-Analyse vor Modifikationen:**
   - Vor der Bearbeitung von geteilten Funktionen, Klassen oder Methoden MUSS eine Auswirkungsanalyse durchgeführt werden:
     `docker exec gitnexus-server gitnexus impact --repo Steinberg-Mixing-Buddy <SymbolName>`
   - Bei Einstufung **HIGH** oder **CRITICAL** ist zwingend vorab Rücksprache mit dem User zu halten.
2. **`detect_changes` vor Commits:**
   - Vor jedem Git-Commit prüfen, ob die Diffs exakt den erwarteten Symbolen und Ausführungspfaden entsprechen:
     `docker exec gitnexus-server gitnexus detect-changes --repo Steinberg-Mixing-Buddy`
3. **Striktes Verbot von blindem Find-and-Replace:**
   - Niemals Symbole über blindes Text-Ersetzen umbenennen; immer die Graph-Abhängigkeiten und Call-Chains berücksichtigen.
4. **Re-Indizierung nach Meilensteinen:**
   - Nach erfolgreichen Code-Änderungen und Commits wird der Graph aktualisiert:
     `docker exec gitnexus-server gitnexus analyze /workspace/Steinberg-Mixing-Buddy`

---

## 🔍 Code Review Graph & Architecture Governance (CRITICAL)

Das Projekt verfügt über einen persistenten **Code Review Graph** (`.code-review-graph/graph.db`), der Multi-Language ASTs (Rust, Swift, C++, TSX, TypeScript) analysiert und Architektur-Communities abbildet.

1. **Token-effizienter Review-Kontext:**
   - Vor der Bearbeitung komplexer Teilbereiche nutzen Agenten bevorzugt `get_review_context_tool` oder `get_minimal_context_tool`, um minimalen, hochpräzisen Kontext zu erhalten (bis zu 98 % Token-Ersparnis).
2. **Impact-Radius & Community-Cohesion:**
   - Vor Architekturänderungen oder Refactorings mit `get_impact_radius_tool` und `get_architecture_overview_tool` prüfen, ob Cross-Community Kopplungen verletzt oder High-Coupling Warnings erzeugt werden.
3. **Change-Detection vor Commits:**
   - Vor Commits mit `detect_changes_tool` gegen den AST-Graphen validieren, welche Funktionen und Flows tatsächlich berührt wurden.
4. **Graph-Aktualisierung bei Meilensteinen:**
   - Nach signifikanten Code-Änderungen den Graph inkrementell via `build_or_update_graph_tool` (oder `code-review-graph update` via Docker) aktualisieren.
   - Siehe Leitfaden: `code-review-graph-how-to.md`.

---

## 🛡️ Acoustic Shock Shield & Gehörschutz-Regeln (CRITICAL)

In Tonstudios arbeiten Nutzer mit hohen Abhörlautstärken. Falsche Pegelsprünge können Gehörschäden verursachen oder Monitore zerstören.

1. **Asymmetrischer Lautstärke-Schutz (`safety_guard.rs`):**
   - **Pegelreduktion (Delta $\le 0.0$ dB):** Jede Absenkung (Leiserstellen) ist IMMER zulässig und darf niemals beschnitten werden.
   - **Pegelanhebung (Delta $> 0.0$ dB):** Ist auf maximal **+3.0 dB pro Schritt** gedecodelt.
   - **A/B-Restore Garantie:** Die Rückkehr auf den ursprünglichen Ausgangswert vor dem Vorhören (`isRestore: true` bzw. Pegel $\le 0.0$ dB) darf **NIEMALS** blockiert werden.
2. **DAW-Automation-Integrität:**
   - **Keine blinden MCU-Fallbacks:** Für Logic Pro niemals blinde MIDI-Fader-Befehle (`apply_fader_delta_with_automation`) absetzen, da diese die DAW-Automation von *Read* auf *Touch* umstellen.
   - Echte Fehler müssen transparent an das HUD gemeldet werden.

---

## 🔑 AI-Engine Resilience, Round-Robin & Quota-Management (CRITICAL)

1. **Proaktives Multi-Key Round-Robin:**
   - Jeder ausgehende Request wechselt automatisch auf den nächsten Key im Pool (`(currentIndex + 1) % keys.length`).
   - Jeder Key wird bei maximal 80 % seines Free-Tier-Limits (z. B. max. 4 Requests/Minute) gedeckelt.
2. **Pacing:**
   - Zwischen aufeinanderfolgenden API-Calls liegt ein Mindestabstand von 1.200 ms.
3. **Automatischer 503-Modell-Shift:**
   - Meldet Google einen `503 ServiceUnavailable` ("Model overloaded") für `gemini-3.8-flash`, schaltet die Session automatisch auf `gemini-3.5-flash-lite` (oder `gemini-3.5-flash`) um. Legacy-Modelle (2.5) sind strikt verboten!

---

## 🔏 macOS TCC Permission & Permanent Codesign Rule (Mandatory for Desktop Builds)

* **Problem:** Unsignierte Tauri-Bundles (`--no-sign`) oder flüchtige Ad-hoc-Signaturen verändern bei jedem Neubau ihren binären Hash. macOS TCC (Transparency, Consent, and Control) entzieht der App dadurch die Accessibility-Berechtigung (Bedienungshilfen) und fordert den Benutzer bei jedem Start erneut auf.
* **Regel:** Nach jedem Erstellen des Release-Bundles und dem Kopieren nach `/Applications/` **MUSS** die App zwingend mit dem permanenten Entwickler-Zertifikat `MixingBuddyDev` signiert werden:
  ```bash
  codesign --force --deep -s "MixingBuddyDev" "/Applications/Oszillation Mixing Buddy.app"
  ```
* **Build-Kette:**
  ```bash
  pnpm --filter desktop tauri build --bundles app --no-sign && rm -rf "/Applications/Oszillation Mixing Buddy.app" && cp -R "target/release/bundle/macos/Oszillation Mixing Buddy.app" /Applications/ && mkdir -p "/Applications/Oszillation Mixing Buddy.app/Contents/Resources" && cp packages/daw-adapters/bin/logic-ax-bridge "/Applications/Oszillation Mixing Buddy.app/Contents/Resources/" && codesign --force --deep -s "MixingBuddyDev" "/Applications/Oszillation Mixing Buddy.app"
  ```

---

## 🚫 Absolutes Verbot von Mocks & Scheindaten (CRITICAL)

1. **Echte Hardware- & DAW-Werte:**
   - Wenn Logic Pro oder Nuendo nicht läuft oder ein Channel-Strip/Plugin nicht geöffnet ist, liefert das System ein leeres Array (`[]`) oder einen echten Fehler.
   - Niemals Scheindaten (`"SoCal"`, `"Kick Drum"`, Mock-Frequenzen) in den Code schreiben oder per `curl` simulieren.
2. **Keine Scheinerfolge:**
   - Wenn eine Bridge-Aktion fehlschlägt, darf der IPC-Server nicht stillschweigend `success: true` zurückgeben. Der echte Fehlergrund muss im HUD sichtbar sein.

---

<!-- gitnexus:start -->
# GitNexus — Code Intelligence

This project is indexed by GitNexus as **Steinberg-Mixing-Buddy** (3769 symbols, 7880 relationships, 300 execution flows). Use the GitNexus MCP tools to understand code, assess impact, and navigate safely.

> Index stale? Run `node .gitnexus/run.cjs analyze` from the project root — it auto-selects an available runner. No `.gitnexus/run.cjs` yet? `npx gitnexus analyze` (npm 11 crash → `npm i -g gitnexus`; #1939).

## Always Do

- **MUST run impact analysis before editing any symbol.** Before modifying a function, class, or method, run `impact({target: "symbolName", direction: "upstream"})` and report the blast radius (direct callers, affected processes, risk level) to the user.
- **MUST run `detect_changes()` before committing** to verify your changes only affect expected symbols and execution flows. For regression review, compare against the default branch: `detect_changes({scope: "compare", base_ref: "main"})`.
- **MUST warn the user** if impact analysis returns HIGH or CRITICAL risk before proceeding with edits.
- When exploring unfamiliar code, use `query({search_query: "concept"})` to find execution flows instead of grepping. It returns process-grouped results ranked by relevance.
- When you need full context on a specific symbol — callers, callees, which execution flows it participates in — use `context({name: "symbolName"})`.
- For security review, `explain({target: "fileOrSymbol"})` lists taint findings (source→sink flows; needs `analyze --pdg`).

## Never Do

- NEVER edit a function, class, or method without first running `impact` on it.
- NEVER ignore HIGH or CRITICAL risk warnings from impact analysis.
- NEVER rename symbols with find-and-replace — use `rename` which understands the call graph.
- NEVER commit changes without running `detect_changes()` to check affected scope.

## Resources

| Resource | Use for |
|----------|---------|
| `gitnexus://repo/Steinberg-Mixing-Buddy/context` | Codebase overview, check index freshness |
| `gitnexus://repo/Steinberg-Mixing-Buddy/clusters` | All functional areas |
| `gitnexus://repo/Steinberg-Mixing-Buddy/processes` | All execution flows |
| `gitnexus://repo/Steinberg-Mixing-Buddy/process/{name}` | Step-by-step execution trace |

## CLI

| Task | Read this skill file |
|------|---------------------|
| Understand architecture / "How does X work?" | `.claude/skills/gitnexus/gitnexus-exploring/SKILL.md` |
| Blast radius / "What breaks if I change X?" | `.claude/skills/gitnexus/gitnexus-impact-analysis/SKILL.md` |
| Trace bugs / "Why is X failing?" | `.claude/skills/gitnexus/gitnexus-debugging/SKILL.md` |
| Rename / extract / split / refactor | `.claude/skills/gitnexus/gitnexus-refactoring/SKILL.md` |
| Tools, resources, schema reference | `.claude/skills/gitnexus/gitnexus-guide/SKILL.md` |
| Index, status, clean, wiki CLI commands | `.claude/skills/gitnexus/gitnexus-cli/SKILL.md` |

<!-- gitnexus:end -->
