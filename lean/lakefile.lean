import Lake
open Lake DSL

package ariveChecks

@[default_target]
lean_exe repochecks where
  root := `RepoChecks
