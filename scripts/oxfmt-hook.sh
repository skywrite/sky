#!/usr/bin/env bash
# Shared PostToolUse auto-format hook for Antigravity (edit_file / write_file)
# and Claude Code (Edit / Write / MultiEdit).
#
# Reads the tool hook JSON payload from stdin, runs oxfmt --write on the target
# file when it lives under src/, packages/, or extensions/, and always fails
# open with valid empty JSON ({}) on stdout so neither harness is blocked.

set -u

emit_ok() {
  printf '{}\n'
  exit 0
}

export PATH="${BUN_INSTALL:+$BUN_INSTALL/bin:}$HOME/.bun/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

BUN_BIN="$(command -v bun 2>/dev/null || true)"
[ -n "$BUN_BIN" ] || emit_ok

SCRIPT_PATH="$(readlink -f "$0" 2>/dev/null || printf '%s' "$0")"
SCRIPT_DIR="$(cd "$(dirname "$SCRIPT_PATH")" 2>/dev/null && pwd -P)" || emit_ok
REPO_ROOT="$(cd "$SCRIPT_DIR/.." 2>/dev/null && pwd -P)" || emit_ok
OXFMT_BIN="$REPO_ROOT/src/node_modules/.bin/oxfmt"
CONFIG_PATH="$REPO_ROOT/.oxfmtrc.json"

[ -e "$OXFMT_BIN" ] && [ -f "$CONFIG_PATH" ] || emit_ok

OXFMT_HOOK_REPO_ROOT="$REPO_ROOT" \
OXFMT_HOOK_BIN="$OXFMT_BIN" \
OXFMT_HOOK_CONFIG="$CONFIG_PATH" \
"$BUN_BIN" --no-env-file -e '
import * as fs from "node:fs"
import * as path from "node:path"

const AGY_TOOLS = new Set([
  "edit_file",
  "write_file",
  "replace_file_content",
  "multi_replace_file_content",
  "write_to_file",
])
const CLAUDE_TOOLS = new Set(["Edit", "Write", "MultiEdit"])

function firstNonEmptyString(...values) {
  for (const value of values) {
    if (typeof value === "string" && value.length > 0) return value
  }
  return null
}

function main() {
  const repoRoot = process.env.OXFMT_HOOK_REPO_ROOT
  const oxfmtBin = process.env.OXFMT_HOOK_BIN
  const configPath = process.env.OXFMT_HOOK_CONFIG
  if (!repoRoot || !oxfmtBin || !configPath) return

  let raw = ""
  try {
    raw = fs.readFileSync(0, "utf8")
  } catch {
    return
  }
  if (!raw.trim()) return

  let payload
  try {
    payload = JSON.parse(raw)
  } catch {
    return
  }
  if (!payload || typeof payload !== "object") return

  // Skip formatting when an Antigravity tool call failed.
  if (typeof payload.error === "string" && payload.error.length > 0) return

  const toolCall = payload.toolCall && typeof payload.toolCall === "object" ? payload.toolCall : null
  if (toolCall && typeof toolCall.name === "string" && toolCall.name.length > 0 && !AGY_TOOLS.has(toolCall.name)) {
    return
  }
  if (typeof payload.tool_name === "string" && payload.tool_name.length > 0 && !CLAUDE_TOOLS.has(payload.tool_name)) {
    return
  }

  // Antigravity PostToolUse: payload.toolCall.args.Path (edit_file / write_file)
  // Claude Code PostToolUse: payload.tool_input.file_path (Edit / Write / MultiEdit)
  const agyArgs = toolCall && toolCall.args && typeof toolCall.args === "object" ? toolCall.args : null
  const claudeInput = payload.tool_input && typeof payload.tool_input === "object" ? payload.tool_input : null

  const target = firstNonEmptyString(
    agyArgs && agyArgs.Path,
    agyArgs && agyArgs.path,
    agyArgs && agyArgs.file_path,
    agyArgs && agyArgs.TargetFile,
    claudeInput && claudeInput.file_path,
    claudeInput && claudeInput.path,
    claudeInput && claudeInput.Path,
  )
  if (!target) return

  const baseDir = typeof payload.cwd === "string" && payload.cwd.length > 0 ? payload.cwd : repoRoot
  const resolved = path.isAbsolute(target) ? target : path.resolve(baseDir, target)

  let realRepoRoot
  let realTarget
  try {
    realRepoRoot = fs.realpathSync(repoRoot)
    realTarget = fs.realpathSync(resolved)
    if (!fs.statSync(realTarget).isFile()) return
  } catch {
    return
  }

  const rel = path.relative(realRepoRoot, realTarget).split(path.sep).join("/")
  if (
    !rel ||
    rel.startsWith("..") ||
    path.isAbsolute(rel) ||
    !(rel.startsWith("src/") || rel.startsWith("packages/") || rel.startsWith("extensions/"))
  ) {
    return
  }

  const gitignorePath = path.join(realRepoRoot, ".gitignore")
  const args = [
    process.execPath,
    "--no-env-file",
    oxfmtBin,
    "--write",
    "--no-error-on-unmatched-pattern",
    "--threads=1",
    "-c",
    ".oxfmtrc.json",
  ]
  if (fs.existsSync(gitignorePath)) {
    args.push("--ignore-path", ".gitignore")
  }
  args.push("--", rel)

  Bun.spawnSync(args, {
    cwd: realRepoRoot,
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
  })
}

try {
  main()
} catch {
  // Always fail open for editor/agent hooks.
}
' >/dev/null 2>&1 || true

emit_ok
