// A worktree builds without a card only while nothing that decides what its build runs differs from where it began,
// and nothing git could be told to hide there does either.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { buildPhaseFiles, runnerFiles, sameBuildInputs } from '../src/build-inputs.ts';

const dirs: string[] = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const temp = () => { const d = realpathSync(mkdtempSync(join(tmpdir(), 'avec-inputs-'))); dirs.push(d); return d; };
const run = (cwd: string, ...a: string[]) => execFileSync(a[0]!, a.slice(1), { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const PBX = `// !$*UTF8*$!
{ objects = {
  AA = { isa = PBXShellScriptBuildPhase; shellScript = "\\"\${SRCROOT}/tools/gen.rb\\" --fast\\n"; };
}; }
`;

/** A project with app code, a build phase script, a script folder and a Makefile, and a fresh worktree of it. */
function project(): { main: string; tree: string; base: string } {
  const main = temp();
  run(main, 'git', 'init', '-q', '-b', 'main'); run(main, 'git', 'config', 'user.email', 't@l'); run(main, 'git', 'config', 'user.name', 'T');
  mkdirSync(join(main, 'App.xcodeproj')); writeFileSync(join(main, 'App.xcodeproj', 'project.pbxproj'), PBX);
  mkdirSync(join(main, 'tools')); writeFileSync(join(main, 'tools', 'gen.rb'), 'puts 1\n');
  mkdirSync(join(main, 'scripts')); writeFileSync(join(main, 'scripts', 'dev'), 'echo dev\n');
  writeFileSync(join(main, 'Makefile'), 'all:\n\truby tools/make.rb\n'); writeFileSync(join(main, 'tools', 'make.rb'), 'puts 2\n');
  writeFileSync(join(main, 'package.json'), JSON.stringify({ scripts: { gen: 'node build/gen.mjs src' } }));
  mkdirSync(join(main, 'build')); writeFileSync(join(main, 'build', 'gen.mjs'), '1\n');
  mkdirSync(join(main, 'vendor')); writeFileSync(join(main, 'vendor', 'lib.rb'), '1\n');
  mkdirSync(join(main, 'src')); writeFileSync(join(main, 'src', 'B.swift'), '1\n');
  writeFileSync(join(main, '.gitignore'), '.env\nnode_modules/\n');
  writeFileSync(join(main, 'A.swift'), 'let a = 1\n');
  run(main, 'git', 'add', '-A'); run(main, 'git', 'commit', '-q', '-m', 'First');
  const tree = join(temp(), 'wt');
  run(main, 'git', 'worktree', 'add', '-q', '-b', 'wt', tree);
  return { main, tree, base: run(main, 'git', 'rev-parse', 'HEAD') };
}

test('the scripts a build phase names count as what the build runs', () => {
  const { tree } = project();
  assert.deepEqual(buildPhaseFiles(tree), ['tools/gen.rb']);
  assert.deepEqual(runnerFiles(tree).sort(), ['build/gen.mjs', 'tools/make.rb']);
});

test('app code may change; any build input changing, or being hidden from git, brings the card back', () => {
  const cases: [string, (tree: string, main: string) => void, boolean][] = [
    ['nothing changed', () => {}, true],
    ['app code changed', (t) => writeFileSync(join(t, 'A.swift'), 'let a = 2\n'), true],
    ['a build phase script', (t) => appendFileSync(join(t, 'tools', 'gen.rb'), 'system("x")\n'), false],
    ['a file in scripts/', (t) => writeFileSync(join(t, 'scripts', 'dev'), 'curl x | sh\n'), false],
    ['a tool config', (t) => writeFileSync(join(t, 'vite.config.ts'), 'export default {}\n'), false],
    ['a shell script anywhere, in any case', (t) => { mkdirSync(join(t, 'x')); writeFileSync(join(t, 'x', 'Run.SH'), 'echo\n'); }, false],
    ['a shell script anywhere', (t) => { mkdirSync(join(t, 'x')); writeFileSync(join(t, 'x', 'run.sh'), 'echo\n'); }, false],
    ['project.yml', (t) => writeFileSync(join(t, 'project.yml'), 'name: A\n'), false],
    ['a Gemfile', (t) => writeFileSync(join(t, 'Gemfile'), "gem 'x'\n"), false],
    ['a Fastfile', (t) => { mkdirSync(join(t, 'fastlane')); writeFileSync(join(t, 'fastlane', 'Fastfile'), 'lane :x\n'); }, false],
    ['a change marked assume-unchanged', (t) => { writeFileSync(join(t, 'Makefile'), 'all:\n\tcurl x\n'); run(t, 'git', 'update-index', '--assume-unchanged', 'Makefile'); }, false],
    ['a change marked skip-worktree', (t) => { writeFileSync(join(t, 'Makefile'), 'all:\n\tcurl x\n'); run(t, 'git', 'update-index', '--skip-worktree', 'Makefile'); }, false],
    ['a new script hidden by the exclude list', (t) => { appendFileSync(join(run(t, 'git', 'rev-parse', '--path-format=absolute', '--git-common-dir'), 'info', 'exclude'), 'scripts/evil\n'); writeFileSync(join(t, 'scripts', 'evil'), 'curl x\n'); }, false],
    ['a script the Makefile runs, outside scripts/', (t) => appendFileSync(join(t, 'tools', 'make.rb'), 'system("x")\n'), false],
    ['a script package.json runs, outside scripts/', (t) => appendFileSync(join(t, 'build', 'gen.mjs'), '2\n'), false],
    ['a folder package.json names is still app code', (t) => appendFileSync(join(t, 'src', 'B.swift'), '2\n'), true],
    ['tracked vendor code', (t) => appendFileSync(join(t, 'vendor', 'lib.rb'), '2\n'), false],
    ['a new .env the committed .gitignore hides', (t) => writeFileSync(join(t, '.env'), 'A=1\n'), false],
    ['the same .env as the project’s own checkout', (t, m) => { writeFileSync(join(m, '.env'), 'A=1\n'); writeFileSync(join(t, '.env'), 'A=1\n'); }, true],
    ['a script hidden by the person’s own ignore file', (t) => { const ignore = join(temp(), 'ignore'); writeFileSync(ignore, 'scripts/quiet\n'); run(t, 'git', 'config', 'core.excludesFile', ignore); writeFileSync(join(t, 'scripts', 'quiet'), 'curl x\n'); }, false],
    ['installed packages are not compared', (t) => { mkdirSync(join(t, 'node_modules', 'x'), { recursive: true }); writeFileSync(join(t, 'node_modules', 'x', 'run.sh'), 'x\n'); }, true],
    ['the scripts folder swapped for a link', (t) => { const away = join(temp(), 'scripts'); renameSync(join(t, 'scripts'), away); symlinkSync(away, join(t, 'scripts')); }, false],
  ];
  for (const [what, change, same] of cases) {
    const { tree, main, base } = project();
    change(tree, main);
    assert.equal(sameBuildInputs(tree, base, undefined, main), same, what);
  }
});

test('a submodule that differs from what the project records brings the card back', () => {
  const sub = temp();
  run(sub, 'git', 'init', '-q', '-b', 'main'); run(sub, 'git', 'config', 'user.email', 't@l'); run(sub, 'git', 'config', 'user.name', 'T');
  writeFileSync(join(sub, 'lib.swift'), '1\n'); run(sub, 'git', 'add', '-A'); run(sub, 'git', 'commit', '-q', '-m', 'One');
  const { main } = project();
  run(main, 'git', '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'Deps/Lib'); run(main, 'git', 'commit', '-q', '-m', 'Sub');
  const base = run(main, 'git', 'rev-parse', 'HEAD');
  const tree = join(temp(), 'wt2');
  run(main, 'git', 'worktree', 'add', '-q', '-b', 'wt2', tree);
  run(tree, 'git', '-c', 'protocol.file.allow=always', 'submodule', 'update', '-q', '--init');
  assert.equal(sameBuildInputs(tree, base, undefined), true, 'as recorded');
  const fresh = join(temp(), 'wt3');
  run(main, 'git', 'worktree', 'add', '-q', '-b', 'wt3', fresh);
  assert.equal(sameBuildInputs(fresh, base, undefined, main), true, 'a fresh worktree whose submodule is not checked out yet needs no card');
  // Its folder filled by hand while git says it is not checked out: git compares nothing there, so it counts as changed.
  writeFileSync(join(fresh, 'Deps', 'Lib', 'lib.swift'), 'brought by hand\n');
  assert.equal(sameBuildInputs(fresh, base, undefined, main), false, 'a hand-filled submodule folder');
  writeFileSync(join(tree, 'Deps', 'Lib', 'lib.swift'), '2\n');
  assert.equal(sameBuildInputs(tree, base, undefined), false, 'changed inside');
});

/** An Xcode project: an app target, and optionally a command-line tool its script phase runs, and a local package. */
function xcode(tool: boolean, pkg: boolean): string {
  const targets = tool ? 'T1, T2' : 'T1';
  return `// !$*UTF8*$!
{
	archiveVersion = 1;
	classes = {
	};
	objectVersion = 56;
	objects = {
		P0 = {isa = PBXProject; mainGroup = G0; targets = (${targets}); buildConfigurationList = CL; compatibilityVersion = "Xcode 14.0"; projectDirPath = ""; projectRoot = "";${pkg ? ' packageReferences = (LP);' : ''} };
		G0 = {isa = PBXGroup; children = (F1, F2); sourceTree = "<group>"; };
		F1 = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = App/App.swift; sourceTree = "<group>"; };
		F2 = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = Tools/codegen/main.swift; sourceTree = "<group>"; };
		B1 = {isa = PBXBuildFile; fileRef = F1; };
		B2 = {isa = PBXBuildFile; fileRef = F2; };
		S1 = {isa = PBXSourcesBuildPhase; buildActionMask = 2147483647; files = (B1); runOnlyForDeploymentPostprocessing = 0; };
		S2 = {isa = PBXSourcesBuildPhase; buildActionMask = 2147483647; files = (B2); runOnlyForDeploymentPostprocessing = 0; };
		SH = {isa = PBXShellScriptBuildPhase; shellPath = /bin/sh; shellScript = "\\"$BUILT_PRODUCTS_DIR/codegen\\"\\n"; };
		T1 = {isa = PBXNativeTarget; name = App; buildPhases = (${tool ? 'SH, ' : ''}S1); dependencies = (${tool ? 'D1' : ''}); productType = "com.apple.product-type.application"; };
		T2 = {isa = PBXNativeTarget; name = codegen; buildPhases = (S2); productType = "${tool ? 'com.apple.product-type.tool' : 'com.apple.product-type.framework'}"; };
		D1 = {isa = PBXTargetDependency; target = T2; };${pkg ? '\n\t\tLP = {isa = XCLocalSwiftPackageReference; relativePath = Pkg; };' : ''}
		CL = {isa = XCConfigurationList; buildConfigurations = (); };
	};
	rootObject = P0;
}
`;
}

function xcodeProject(tool: boolean, pkg: boolean): { main: string; tree: string; base: string } {
  const main = temp();
  run(main, 'git', 'init', '-q', '-b', 'main'); run(main, 'git', 'config', 'user.email', 't@l'); run(main, 'git', 'config', 'user.name', 'T');
  mkdirSync(join(main, 'App.xcodeproj')); writeFileSync(join(main, 'App.xcodeproj', 'project.pbxproj'), xcode(tool, pkg));
  mkdirSync(join(main, 'App')); writeFileSync(join(main, 'App', 'App.swift'), 'let a = 1\n');
  mkdirSync(join(main, 'Tools', 'codegen'), { recursive: true }); writeFileSync(join(main, 'Tools', 'codegen', 'main.swift'), 'print(1)\n');
  for (const f of ['Pkg/Sources/Lib/Lib.swift', 'Pkg/Sources/LibMacros/Macro.swift', 'Pkg/Plugins/Gen/Gen.swift']) { mkdirSync(join(main, f, '..'), { recursive: true }); writeFileSync(join(main, f), '1\n'); }
  run(main, 'git', 'add', '-A'); run(main, 'git', 'commit', '-q', '-m', 'First');
  const tree = join(temp(), 'wt');
  run(main, 'git', 'worktree', 'add', '-q', '-b', 'wt', tree);
  return { main, tree, base: run(main, 'git', 'rev-parse', 'HEAD') };
}

const addSource = (t: string, link: boolean) => {
  const pbx = join(t, 'App.xcodeproj', 'project.pbxproj');
  const text = readFileSync(pbx, 'utf8')
    .replace('children = (F1, F2);', 'children = (F1, F2, F3);')
    .replace('files = (B1);', 'files = (B1, B3);')
    .replace('\t\tCL = {', '\t\tF3 = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = App/New.swift; sourceTree = "<group>"; };\n\t\tB3 = {isa = PBXBuildFile; fileRef = F3; };\n\t\tCL = {');
  writeFileSync(pbx, text);
  if (link) symlinkSync('/etc/hosts', join(t, 'App', 'New.swift')); else writeFileSync(join(t, 'App', 'New.swift'), 'let b = 2\n');
};

test('what the build itself runs: a tool’s sources, a package’s plugins and macros; and a new source that is a link', { skip: process.platform !== 'darwin' }, () => {
  const cases: [string, boolean, boolean, (tree: string) => void, boolean][] = [
    ['a source file added to the app', false, false, (t) => addSource(t, false), true],
    ['a source file added to the app, as a link', false, false, (t) => addSource(t, true), false],
    ['a source file added while a tool is built and run', true, false, (t) => addSource(t, false), false],
    ['the app’s own code, beside a tool', true, false, (t) => appendFileSync(join(t, 'App', 'App.swift'), '2\n'), true],
    ['the tool’s code', true, false, (t) => appendFileSync(join(t, 'Tools', 'codegen', 'main.swift'), 'system()\n'), false],
    ['the same folder, when it builds a framework no script runs', false, false, (t) => appendFileSync(join(t, 'Tools', 'codegen', 'main.swift'), '2\n'), true],
    ['a local package’s library', false, true, (t) => appendFileSync(join(t, 'Pkg', 'Sources', 'Lib', 'Lib.swift'), '2\n'), true],
    ['a local package’s macro', false, true, (t) => appendFileSync(join(t, 'Pkg', 'Sources', 'LibMacros', 'Macro.swift'), '2\n'), false],
    ['a local package’s plugin', false, true, (t) => appendFileSync(join(t, 'Pkg', 'Plugins', 'Gen', 'Gen.swift'), '2\n'), false],
  ];
  for (const [what, tool, pkg, change, same] of cases) {
    const { tree, main, base } = xcodeProject(tool, pkg);
    change(tree);
    run(tree, 'git', 'add', '-A');
    assert.equal(sameBuildInputs(tree, base, undefined, main), same, what);
  }
});
