import Lean

namespace RepoChecks

def contains (haystack needle : String) : Bool :=
  (haystack.splitOn needle).length > 1

def require (cond : Bool) (msg : String) : IO Unit := do
  unless cond do throw (IO.userError msg)

partial def findRepoRootFrom (cur : System.FilePath) (fuel : Nat) : IO System.FilePath := do
  if fuel == 0 then
    throw (IO.userError s!"could not find repo root (package.json) from {cur}")
  if (← (cur / "package.json").pathExists) then
    return cur
  match cur.parent with
  | some parent => findRepoRootFrom parent (fuel - 1)
  | none => throw (IO.userError s!"could not find repo root (package.json) from {cur}")

def findRepoRoot : IO System.FilePath := do
  match ← IO.getEnv "ARIVE_REPO_ROOT" with
  | some value => pure value
  | none =>
    let cwd ← IO.currentDir
    findRepoRootFrom (← IO.FS.realPath cwd) 64

def frontmatter (text : String) : Option String :=
  match text.splitOn "\n" with
  | first :: rest =>
    if first.trim == "---" then
      let rec go (acc : List String) : List String → Option String
        | [] => none
        | line :: tail =>
          if line.trim == "---" then some (String.intercalate "\n" acc.reverse)
          else go (line :: acc) tail
      go [] rest
    else none
  | [] => none

def fieldValue (fm : String) (key : String) : Option String :=
  let pfx := key ++ ":"
  fm.splitOn "\n" |>.findSome? fun line =>
    let t := line.trim
    if t.startsWith pfx then some (String.drop t pfx.length |>.trim) else none

def tailLines (text : String) (n : Nat) : String :=
  let lines := text.splitOn "\n"
  let start := if n >= lines.length then 0 else lines.length - n
  String.intercalate "\n" (lines.drop start)

def parseJsonFile (path : System.FilePath) : IO Lean.Json := do
  let text ← IO.FS.readFile path
  match Lean.Json.parse text with
  | .ok json => pure json
  | .error err => throw (IO.userError s!"{path}: invalid JSON: {err}")

def runChecks : IO Unit := do
  let root ← findRepoRoot

  -- Required repository files
  let required := [
    "package.json", "tsconfig.json", "AGENTS.md", "README.md", "CREDITS.md",
    "CHANGELOG.md", "LICENSE", "src/index.ts", "src/core/version.ts",
    "src/local/skills.ts", "src/core/catalog.ts", "src/local/verify/tools.ts",
    "scripts/check-coverage.ts", "tests/verify-coverage.test.ts",
    "lean/lakefile.lean", "lean/RepoChecks.lean"
  ]
  for rel in required do
    unless (← (root / rel).pathExists) do
      throw (IO.userError s!"missing required repo file: {rel}")

  -- package.json scripts and version consistency
  let pkg ← parseJsonFile (root / "package.json")
  let pkgVersion ← match pkg.getObjVal? "version" with
    | .ok (.str v) => pure v
    | _ => throw (IO.userError "package.json missing string version")
  let scripts ← match pkg.getObjVal? "scripts" with
    | .ok s => pure s
    | .error e => throw (IO.userError s!"package.json scripts missing: {e}")
  for name in ["start", "test", "test:coverage", "verify", "tsc", "check:lean"] do
    match scripts.getObjVal? name with
    | .ok (.str v) => require (v.trim != "") s!"empty package.json script: {name}"
    | _ => throw (IO.userError s!"missing package.json script: {name}")

  let versionTs ← IO.FS.readFile (root / "src" / "core" / "version.ts")
  require (contains versionTs s!"export const VERSION = \"{pkgVersion}\"")
    s!"src/core/version.ts VERSION does not match package.json {pkgVersion}"

  let exampleCfg ← parseJsonFile (root / "arive.config.example.json")
  let exampleServer ← match exampleCfg.getObjVal? "server" with
    | .ok s => pure s
    | .error e => throw (IO.userError s!"arive.config.example.json server missing: {e}")
  let exampleVersion ← match exampleServer.getObjVal? "version" with
    | .ok (.str v) => pure v
    | _ => throw (IO.userError "arive.config.example.json missing server.version")
  require (exampleVersion == pkgVersion)
    s!"arive.config.example.json version {exampleVersion} does not match package.json {pkgVersion}"

  let changelog ← IO.FS.readFile (root / "CHANGELOG.md")
  require (contains changelog s!"## {pkgVersion}")
    s!"CHANGELOG.md missing ## {pkgVersion}"
  require (contains changelog "verify_*") "CHANGELOG.md missing verify_* entry"
  require (contains changelog "check:lean") "CHANGELOG.md missing check:lean entry"

  -- Documentation references
  let readme ← IO.FS.readFile (root / "README.md")
  require (contains readme "verify_*") "README.md missing verify_* namespace"
  require (contains readme "check:lean") "README.md missing check:lean command"
  let agents ← IO.FS.readFile (root / "AGENTS.md")
  require (contains agents "verify_*") "AGENTS.md missing verify_* namespace"
  require (contains agents "check:lean") "AGENTS.md missing check:lean command"

  -- Every vendored skill has valid frontmatter and matching directory name
  let skillsDir := root / ".agents" / "skills"
  require (← skillsDir.isDir) "missing .agents/skills directory"
  let entries ← skillsDir.readDir
  let mut skillCount := 0
  for e in entries do
    let dir := skillsDir / e.fileName
    if (← dir.isDir) then
      skillCount := skillCount + 1
      let skillPath := dir / "SKILL.md"
      unless (← skillPath.pathExists) do
        throw (IO.userError s!"skill missing SKILL.md: {e.fileName}")
      let skill ← IO.FS.readFile skillPath
      let fm ← match frontmatter skill with
        | some f => pure f
        | none => throw (IO.userError s!"skill missing frontmatter: {e.fileName}")
      match fieldValue fm "name" with
      | some n => require (n == e.fileName) s!"skill name mismatch in {e.fileName}: {n}"
      | none => throw (IO.userError s!"skill missing name: {e.fileName}")
      match fieldValue fm "description" with
      | some d => require (d != "") s!"skill empty description: {e.fileName}"
      | none => throw (IO.userError s!"skill missing description: {e.fileName}")
  require (skillCount > 0) "no skills discovered"

  -- grill-me skill, license, provenance, and rejected skills
  let skillDir := skillsDir / "grill-me"
  let skill ← IO.FS.readFile (skillDir / "SKILL.md")
  let license ← IO.FS.readFile (skillDir / "LICENSE")
  let credits ← IO.FS.readFile (root / "CREDITS.md")
  require (contains skill "design tree") "grill-me missing design tree"
  require (contains skill "frontier") "grill-me missing frontier"
  require (contains license "MIT License") "grill-me LICENSE missing MIT text"
  require (contains license "Copyright (c) 2026 Matt Pocock") "grill-me LICENSE missing copyright"
  require (contains credits "- **Grill-me skill** — <https://github.com/mattpocock/skills> (MIT)")
    "CREDITS.md missing Grill-me provenance"
  let beforeInspiration := (credits.splitOn "## Inspiration").headD ""
  require (contains beforeInspiration "- **Grill-me skill**")
    "CREDITS.md Grill-me bullet not before ## Inspiration"
  for rejected in ["improve-codebase-architecture", "ui-taste", "grilling"] do
    if (← (skillsDir / rejected).pathExists) then
      throw (IO.userError s!"rejected skill directory present: {rejected}")

  -- Run the repository's full TypeScript verification suite
  let out ← IO.Process.output {
    cmd := "bun",
    args := #["run", "verify"],
    cwd := some root
  }
  unless out.exitCode == 0 do
    throw (IO.userError s!"bun run verify failed (exit {out.exitCode})\nstdout tail:\n{tailLines out.stdout 30}\nstderr tail:\n{tailLines out.stderr 30}")

  IO.println s!"ok: {required.length} required files, version {pkgVersion}, {skillCount} skills, docs, grill-me provenance, and bun run verify (exit 0) passed"

end RepoChecks

def main : IO UInt32 := do
  try
    RepoChecks.runChecks
    return 0
  catch e =>
    IO.eprintln s!"error: {e}"
    return 1
