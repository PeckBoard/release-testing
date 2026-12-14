// Read-only git for the New Run form and the start flow (PLAN.md, HTTP Routes:
// `GET options`, `POST start`). Every command goes through `peckboard_exec`
// as `git -C <absolute path> …` in the chosen Peckboard folder (`folder_id`,
// capability `exec-folders`): the page is global (no folder scope), so core
// runs the program with that folder as its working directory and read root
// (checked and audited by core), and `-C` points git at the repository or
// worktree inside it. Refs and paths are validated first and passed as their
// own argv items (never a shell), refs after `--end-of-options` so a value
// can never be read as an option.
//
// Nested repositories are found with a bounded `find` (git cannot list
// directories): at most 3 levels below the folder, skipping node_modules,
// target, hidden directories and linked worktrees.

import { type Folder, exec, listFolders } from "./host";

// ── Validation ──────────────────────────────────────────────────────────────

const REF_RE = /^[A-Za-z0-9_][A-Za-z0-9._/-]{0,199}$/;

/// A plain ref name (branch, tag or commit sha): letters, digits, `._/-`, not
/// starting with `-` or `.`, no `..`, `//`, `/.`, `@{`, trailing `/`, `.` or
/// `.lock`. Throws naming the field.
export function assertPlainRef(field: string, ref: unknown): string {
  const v = typeof ref === "string" ? ref.trim() : "";
  if (!v) throw new Error(`${field} is required`);
  if (
    !REF_RE.test(v) ||
    v.includes("..") ||
    v.includes("//") ||
    v.includes("/.") ||
    v.endsWith("/") ||
    v.endsWith(".") ||
    v.endsWith(".lock")
  ) {
    throw new Error(`${field} '${clipText(v, 80)}' is not a plain ref name (a branch name or a commit sha)`);
  }
  return v;
}

const SHA_RE = /^[0-9a-f]{7,40}$/i;
export function looksLikeSha(v: string): boolean {
  return SHA_RE.test(v);
}

/// An absolute, normalized path equal to `root` or below it. Throws naming
/// the field. Membership in a discovered list is checked by the caller.
export function assertPathInside(field: string, path: unknown, root: string): string {
  const v = typeof path === "string" ? path.trim() : "";
  if (!v) throw new Error(`${field} is required`);
  const bad =
    !v.startsWith("/") ||
    /[\u0000-\u001f]/.test(v) ||
    v.includes("//") ||
    v.split("/").some((seg) => seg === "." || seg === "..") ||
    (v.length > 1 && v.endsWith("/"));
  if (bad) throw new Error(`${field} '${clipText(v, 120)}' is not an absolute normalized path`);
  if (!isInside(v, root)) throw new Error(`${field} ${v} is not inside the folder ${root}`);
  return v;
}

export function isInside(path: string, root: string): boolean {
  const r = root.length > 1 && root.endsWith("/") ? root.slice(0, -1) : root;
  return path === r || path.startsWith(r === "/" ? "/" : r + "/");
}

function clipText(s: string, max: number): string {
  return s.length <= max ? s : s.slice(0, max - 1) + "…";
}

// ── Running git ─────────────────────────────────────────────────────────────

export interface GitOut {
  code: number | null;
  stdout: string;
  stderr: string;
}

/// The Peckboard folder programs run in: set by [`requireFolder`], which
/// starts every flow that runs git or find (the options form and a run's
/// start). Every path those flows pass lies inside it (`assertPathInside`).
/// Host calls are synchronous, so one flow never sees another's folder.
let execFolder: string | null = null;

function folderForExec(): string {
  if (!execFolder) throw new Error("no folder chosen: pick a folder first");
  return execFolder;
}

export function git(dir: string, args: string[]): GitOut {
  const r = exec("git", ["-C", dir, ...args], 60, folderForExec());
  return { code: r?.exit_code ?? null, stdout: String(r?.stdout ?? ""), stderr: String(r?.stderr ?? "") };
}

/// Run git and return stdout, or throw with the command and git's message.
export function gitOk(dir: string, args: string[]): string {
  const r = git(dir, args);
  if (r.code !== 0) {
    const msg = (r.stderr || r.stdout).trim().split("\n").slice(0, 3).join(" ");
    throw new Error(`git ${args.join(" ")} failed in ${dir}: ${clipText(msg || `exit ${r.code}`, 300)}`);
  }
  return r.stdout;
}

// ── Parsers (pure) ──────────────────────────────────────────────────────────

export interface Worktree {
  path: string;
  /// short branch name, or null when detached
  branch: string | null;
  head: string;
  /// the repository's main worktree (first entry)
  main: boolean;
}

/// Parse `git worktree list --porcelain`. Bare and prunable entries are
/// dropped.
export function parseWorktrees(out: string): Worktree[] {
  const res: Worktree[] = [];
  let first = true;
  for (const block of out.split(/\n\s*\n/)) {
    const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);
    if (!lines.length) continue;
    let path = "";
    let head = "";
    let branch: string | null = null;
    let skip = false;
    for (const l of lines) {
      if (l.startsWith("worktree ")) path = l.slice(9);
      else if (l.startsWith("HEAD ")) head = l.slice(5);
      else if (l.startsWith("branch ")) branch = l.slice(7).replace(/^refs\/heads\//, "");
      else if (l === "bare" || l.startsWith("prunable")) skip = true;
    }
    const isMain = first;
    first = false;
    if (!path || skip) continue;
    res.push({ path, branch, head, main: isMain });
  }
  return res;
}

export interface Branch {
  name: string;
  sha: string;
  default: boolean;
}

const US = "\u001f";

/// Parse `for-each-ref --format=%(refname:short)%1f%(objectname) refs/heads`.
export function parseBranches(out: string, defaultBranch: string | null): Branch[] {
  const res: Branch[] = [];
  for (const line of out.split("\n")) {
    const [name, sha] = line.split(US);
    if (!name || !sha) continue;
    res.push({ name: name.trim(), sha: sha.trim(), default: name.trim() === defaultBranch });
  }
  return res;
}

export interface Commit {
  sha: string;
  short: string;
  subject: string;
  date: string;
}

export const LOG_FORMAT = "--format=%H%x1f%h%x1f%cI%x1f%s";

/// Parse `git log` output written with LOG_FORMAT.
export function parseLog(out: string): Commit[] {
  const res: Commit[] = [];
  for (const line of out.split("\n")) {
    const parts = line.split(US);
    if (parts.length < 4 || !parts[0]) continue;
    res.push({ sha: parts[0], short: parts[1], date: parts[2], subject: parts.slice(3).join(US) });
  }
  return res;
}

// ── Repository discovery ────────────────────────────────────────────────────

/// Directories below the folder that are never walked (besides hidden ones).
export const WALK_SKIP = ["node_modules", "target", "release-testing-worktrees"];
/// How deep the walk goes: `.git` entries of directories at most this many
/// levels below the folder.
export const WALK_MAX_DEPTH = 3;

/// `find` arguments listing every `.git` entry of the folder and of the
/// directories at most WALK_MAX_DEPTH levels below it, never descending into
/// hidden directories (`.git` included) or WALK_SKIP. A `.git` directory is
/// printed once, a `.git` file (submodule or linked worktree) twice in a row,
/// so the output says which is which without `-printf` (not in BSD find).
/// `-H` follows the folder itself when it is a symlink.
export function walkArgs(root: string): string[] {
  const skip = WALK_SKIP.flatMap((n) => ["-o", "-name", n]);
  return [
    "-H",
    root,
    "-mindepth",
    "1",
    "-maxdepth",
    String(WALK_MAX_DEPTH + 1),
    "(",
    "-name",
    ".git",
    "-type",
    "d",
    "-prune",
    "-print",
    ")",
    "-o",
    "(",
    "-name",
    ".git",
    "-type",
    "f",
    "-print",
    "-print",
    ")",
    "-o",
    "(",
    "-type",
    "d",
    "(",
    "-name",
    ".*",
    ...skip,
    ")",
    "-prune",
    ")",
  ];
}

/// Parse `find walkArgs(root)` output: the directories holding a `.git`
/// directory and those holding a `.git` file (a line printed twice in a
/// row). Lines outside the folder or deeper than the walk are dropped.
export function parseWalk(out: string, root: string): { dirs: string[]; gitfiles: string[] } {
  const lines = out.split("\n").filter((l) => l.length > 0);
  const dirs: string[] = [];
  const gitfiles: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const file = lines[i + 1] === line;
    if (file) i++;
    if (!line.endsWith("/.git")) continue;
    const d = line.slice(0, -"/.git".length) || "/";
    if (!isInside(d, root)) continue;
    const rel = relName(d, root);
    if (rel !== "." && rel.split("/").length > WALK_MAX_DEPTH) continue;
    (file ? gitfiles : dirs).push(d);
  }
  return { dirs, gitfiles };
}

/// A `.git` file belongs to a submodule when its git directory lies under a
/// `modules` directory; otherwise it is a linked worktree (or broken).
function isSubmodule(dir: string): boolean {
  const r = git(dir, ["rev-parse", "--absolute-git-dir"]);
  return r.code === 0 && /[\\/]modules[\\/]/.test(r.stdout.trim());
}

/// The bounded walk: repository paths (directories whose `.git` is a
/// directory, or a submodule gitfile, and the folder itself whenever it has
/// a `.git`, so a folder that is a linked worktree is still offered). Other
/// linked worktrees (gitfiles below the folder) are skipped with everything
/// below them. Null when `find` failed (not granted, not found).
export function walkRepos(root: string): string[] | null {
  const r = exec("find", walkArgs(root), 30, folderForExec());
  // find exits 1 when it could not read some directory; what it printed
  // still stands (the old walk skipped unreadable directories too).
  if (r?.exit_code !== 0 && r?.exit_code !== 1) return null;
  const { dirs, gitfiles } = parseWalk(String(r.stdout ?? ""), root);
  const out = [...dirs];
  const linked: string[] = [];
  for (const d of gitfiles) {
    if (d === root || isSubmodule(d)) out.push(d);
    else linked.push(d);
  }
  return out.filter((p) => !linked.some((w) => isInside(p, w)));
}

export interface Repo {
  path: string;
  /// path relative to the folder; "." for the folder itself
  name: string;
}

export function relName(path: string, root: string): string {
  if (path === root) return ".";
  return path.startsWith(root + "/") ? path.slice(root.length + 1) : path;
}

/// Repositories in the folder, the folder itself first, then by path.
export function discoverRepos(folderPath: string): Repo[] {
  let paths: string[] = [];
  try {
    paths = walkRepos(folderPath) ?? [];
  } catch (_e) {
    paths = [];
  }
  if (!paths.length) {
    // No find, or the walk failed: offer the folder itself when it is a
    // repository's top level.
    const top = git(folderPath, ["rev-parse", "--show-toplevel"]);
    if (top.code === 0 && top.stdout.trim() === folderPath) paths = [folderPath];
  }
  const uniq = [...new Set(paths)].filter((p) => isInside(p, folderPath));
  uniq.sort((a, b) => (a === folderPath ? -1 : b === folderPath ? 1 : a.localeCompare(b)));
  return uniq.map((path) => ({ path, name: relName(path, folderPath) }));
}

// ── Repository facts ────────────────────────────────────────────────────────

/// The worktrees of `repo` that lie inside the folder, without the planner's
/// own detached worktrees.
export function listWorktrees(repo: string, folderPath: string): Worktree[] {
  return parseWorktrees(gitOk(repo, ["worktree", "list", "--porcelain"])).filter(
    (w) => isInside(w.path, folderPath) && !w.path.includes("/release-testing-worktrees/"),
  );
}

export function listBranchNames(repo: string): { name: string; sha: string }[] {
  return parseBranches(
    gitOk(repo, ["for-each-ref", `--format=%(refname:short)${US}%(objectname)`, "refs/heads"]),
    null,
  ).map(({ name, sha }) => ({ name, sha }));
}

/// The default branch: origin's HEAD when it names a local branch, else
/// main, master, the main worktree's branch, or the first branch.
export function defaultBranch(repo: string, branches: string[], mainWorktreeBranch: string | null): string | null {
  const r = git(repo, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
  if (r.code === 0) {
    const name = r.stdout.trim().replace(/^origin\//, "");
    if (branches.includes(name)) return name;
  }
  for (const n of ["main", "master"]) if (branches.includes(n)) return n;
  if (mainWorktreeBranch && branches.includes(mainWorktreeBranch)) return mainWorktreeBranch;
  return branches[0] ?? null;
}

export function recentCommits(repo: string, ref: string, n = 100): Commit[] {
  return parseLog(gitOk(repo, ["log", `-n${n}`, LOG_FORMAT, "--end-of-options", ref, "--"]));
}

/// Resolve a ref to its full commit sha, or throw naming the field.
export function resolveCommit(repo: string, field: string, ref: string): string {
  const r = git(repo, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`]);
  const sha = r.stdout.trim();
  if (r.code !== 0 || !/^[0-9a-f]{40}([0-9a-f]{24})?$/i.test(sha)) {
    throw new Error(`${field} '${ref}' is not a commit in ${repo}`);
  }
  return sha.toLowerCase();
}

/// `git merge-base --is-ancestor a b`: exit 0 yes, 1 no, anything else fails.
export function isAncestor(repo: string, a: string, b: string): boolean {
  const r = git(repo, ["merge-base", "--is-ancestor", "--end-of-options", a, b]);
  if (r.code === 0) return true;
  if (r.code === 1) return false;
  throw new Error(`git merge-base --is-ancestor failed in ${repo}: ${clipText(r.stderr.trim(), 300)}`);
}

/// Local branches whose tip contains `sha`.
export function branchesContaining(repo: string, sha: string): string[] {
  return gitOk(repo, ["for-each-ref", "--format=%(refname:short)", "--contains", sha, "refs/heads"])
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
}

// ── The folder → repository → worktree chain ────────────────────────────────

export function requireFolder(folderId: unknown): Folder {
  const id = typeof folderId === "string" ? folderId.trim() : "";
  if (!id) throw new Error("folder_id is required");
  const folders = listFolders();
  const folder = folders.find((f) => f.id === id);
  if (!folder) {
    const shown = folders.slice(0, 20).map((f) => `${f.id} (${f.name})`);
    throw new Error(
      `folder ${id} not found` +
        (shown.length
          ? `; folders: ${shown.join(", ")}${folders.length > 20 ? ` and ${folders.length - 20} more` : ""}`
          : ""),
    );
  }
  execFolder = folder.id;
  return folder;
}

/// The chosen repository: `repo` when given (must be a discovered one),
/// else the first. Null when the folder holds none and none was asked for.
export function chooseRepo(folder: Folder, repos: Repo[], repo: unknown): Repo | null {
  if (typeof repo === "string" && repo.trim()) {
    const path = assertPathInside("repo_path", repo, folder.path);
    const hit = repos.find((r) => r.path === path);
    if (!hit) {
      throw new Error(
        `repo_path ${path} is not a git repository found in folder ${folder.name}` +
          (repos.length ? `; found: ${repos.map((r) => r.path).join(", ")}` : "; it has none"),
      );
    }
    return hit;
  }
  return repos[0] ?? null;
}

export function chooseWorktree(folder: Folder, worktrees: Worktree[], worktree: unknown): Worktree | null {
  if (typeof worktree === "string" && worktree.trim()) {
    const path = assertPathInside("worktree_path", worktree, folder.path);
    const hit = worktrees.find((w) => w.path === path);
    if (!hit) {
      throw new Error(
        `worktree_path ${path} is not a worktree of the chosen repository inside the folder` +
          (worktrees.length ? `; worktrees: ${worktrees.map((w) => w.path).join(", ")}` : ""),
      );
    }
    return hit;
  }
  return worktrees.find((w) => w.main) ?? worktrees[0] ?? null;
}

// ── GET options ─────────────────────────────────────────────────────────────

export interface Options {
  folder: Folder;
  repos: Repo[];
  repo: string | null;
  default_branch: string | null;
  worktrees: Worktree[];
  worktree: string | null;
  branches: Branch[];
  ref: string | null;
  commits: Commit[];
  base_commits: Commit[];
}

export function gitOptions(q: { folder_id?: string; repo?: string; worktree?: string; ref?: string }): Options {
  const folder = requireFolder(q.folder_id);
  const repos = discoverRepos(folder.path);
  const repo = chooseRepo(folder, repos, q.repo);
  const empty: Options = {
    folder,
    repos,
    repo: null,
    default_branch: null,
    worktrees: [],
    worktree: null,
    branches: [],
    ref: null,
    commits: [],
    base_commits: [],
  };
  if (!repo) return empty;
  const worktrees = listWorktrees(repo.path, folder.path);
  const wt = chooseWorktree(folder, worktrees, q.worktree);
  const names = listBranchNames(repo.path);
  const mainBranch = worktrees.find((w) => w.main)?.branch ?? null;
  const def = defaultBranch(
    repo.path,
    names.map((b) => b.name),
    mainBranch,
  );
  const branches = names.map((b) => ({ ...b, default: b.name === def }));
  let ref: string | null = null;
  if (typeof q.ref === "string" && q.ref.trim()) ref = assertPlainRef("ref", q.ref);
  else ref = wt?.branch ?? def ?? wt?.head ?? null;
  const commits = ref ? recentCommits(repo.path, ref) : [];
  const base_commits = def ? (def === ref ? commits : recentCommits(repo.path, def)) : [];
  return {
    folder,
    repos,
    repo: repo.path,
    default_branch: def,
    worktrees,
    worktree: wt?.path ?? null,
    branches,
    ref,
    commits,
    base_commits,
  };
}
