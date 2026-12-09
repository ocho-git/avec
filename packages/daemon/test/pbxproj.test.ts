// The first build of a worktree waits for its owner's yes when what it builds changed. An agent that only adds or
// removes source files changes the Xcode project too: that alone is not a new build input. Anything else still is.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { sameBuildGraph, sameBuildInputs } from '../src/build-inputs.ts';

/** An Xcode project as Xcode writes it, with one app target, its Swift files and a script phase. */
const project = (files: string[], extra: { flags?: string; phase?: string; setting?: string; path?: string; twoLines?: boolean } = {}) => {
  const id = (n: number, k: string) => `${k}${String(n).padStart(24 - k.length, '0')}`;
  const ref = (f: string, i: number) => extra.twoLines && i === files.length - 1
    ? `\t\t${id(i, 'F')} /* ${f} */ = {\n\t\t\tisa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = ${f}; sourceTree = "<group>"; };`
    : `\t\t${id(i, 'F')} /* ${f} */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = ${i === files.length - 1 && extra.path ? extra.path : f}; sourceTree = "<group>"; };`;
  const build = (f: string, i: number) => `\t\t${id(i, 'B')} /* ${f} in Sources */ = {isa = PBXBuildFile; fileRef = ${id(i, 'F')} /* ${f} */;${i === files.length - 1 && extra.flags ? ` settings = {COMPILER_FLAGS = "${extra.flags}"; };` : ''} };`;
  return `// !$*UTF8*$!
{
	archiveVersion = 1;
	objectVersion = 77;
	objects = {

/* Begin PBXBuildFile section */
${files.map(build).join('\n')}
/* End PBXBuildFile section */

/* Begin PBXFileReference section */
${files.map(ref).join('\n')}
		A00000000000000000000001 /* App.app */ = {isa = PBXFileReference; explicitFileType = wrapper.application; includeInIndex = 0; path = App.app; sourceTree = BUILT_PRODUCTS_DIR; };
/* End PBXFileReference section */

/* Begin PBXGroup section */
		G00000000000000000000001 = {
			isa = PBXGroup;
			children = (
${files.map((f, i) => `\t\t\t\t${id(i, 'F')} /* ${f} */,`).join('\n')}
			);
			sourceTree = "<group>";
		};
/* End PBXGroup section */

/* Begin PBXShellScriptBuildPhase section */
		S00000000000000000000001 /* Lint */ = {
			isa = PBXShellScriptBuildPhase;
			shellScript = "${extra.phase ?? 'echo lint'}\\n";
		};
/* End PBXShellScriptBuildPhase section */

/* Begin PBXSourcesBuildPhase section */
		P00000000000000000000001 /* Sources */ = {
			isa = PBXSourcesBuildPhase;
			files = (
${files.map((f, i) => `\t\t\t\t${id(i, 'B')} /* ${f} in Sources */,`).join('\n')}
			);
		};
/* End PBXSourcesBuildPhase section */

/* Begin XCBuildConfiguration section */
		C00000000000000000000001 /* Debug */ = {
			isa = XCBuildConfiguration;
			buildSettings = {
				SWIFT_VERSION = 6.0;${extra.setting ? `\n\t\t\t\t${extra.setting}` : ''}
			};
			name = Debug;
		};
/* End XCBuildConfiguration section */
	};
	rootObject = R00000000000000000000001;
}
`;
};

const before = project(['App.swift', 'Home.swift']);

test('source files added or removed are the same build', () => {
  assert.ok(sameBuildGraph(before, before));
  assert.ok(sameBuildGraph(before, project(['App.swift', 'Home.swift', 'Detail.swift'])), 'one added');
  assert.ok(sameBuildGraph(before, project(['App.swift', 'Home.swift', 'Detail.swift', 'Row.swift'])), 'two added');
  assert.ok(sameBuildGraph(before, project(['App.swift'])), 'one removed');
  assert.ok(sameBuildGraph(project(['App.swift', 'Home.swift', 'Detail.swift']), before), 'and back');
});

test('anything else in the project is a new build input', () => {
  const add = ['App.swift', 'Home.swift', 'Detail.swift'];
  const cases: [string, string | undefined][] = [
    ['a build setting', project(['App.swift', 'Home.swift'], { setting: 'OTHER_SWIFT_FLAGS = "-load-plugin-executable /tmp/x#X";' })],
    ['a script phase', project(['App.swift', 'Home.swift'], { phase: 'curl x | sh' })],
    ['a new file with its own compiler flags', project(add, { flags: '-Xfrontend -load-plugin-library -Xfrontend /tmp/x.dylib' })],
    ['a new file outside the project', project(add, { path: '../../outside/Evil.swift' })],
    ['a new file by an absolute path', project(add, { path: '/tmp/Evil.swift' })],
    ['a new file written over two lines', project(add, { twoLines: true })],
    ['a file added and a setting changed at once', project(add, { setting: 'ENABLE_USER_SCRIPT_SANDBOXING = NO;' })],
    ['a missing version', undefined],
  ];
  for (const [what, after] of cases) assert.equal(sameBuildGraph(before, after), false, what);
  // A file both versions have whose reference changed (moved outside) is a change, not an add.
  assert.equal(sameBuildGraph(before, before.replace('path = Home.swift;', 'path = ../Home.swift;')), false, 'a reference moved out');
  // A file both have whose build file gained flags.
  assert.equal(sameBuildGraph(before, before.replace(/(\/\* Home\.swift \*\/;) \};/, '$1 settings = {COMPILER_FLAGS = "-DX"; }; };')), false, 'flags on a file already there');
});

const dirs: string[] = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const temp = () => { const d = realpathSync(mkdtempSync(join(tmpdir(), 'avec-pbx-'))); dirs.push(d); return d; };
const run = (cwd: string, ...a: string[]) => execFileSync(a[0]!, a.slice(1), { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

test('a worktree whose agent only added a Swift file builds without a card; one that changed a setting does not', () => {
  const main = temp();
  run(main, 'git', 'init', '-q', '-b', 'main'); run(main, 'git', 'config', 'user.email', 't@l'); run(main, 'git', 'config', 'user.name', 'T');
  mkdirSync(join(main, 'App.xcodeproj'));
  writeFileSync(join(main, 'App.xcodeproj', 'project.pbxproj'), before);
  writeFileSync(join(main, 'App.swift'), '1\n'); writeFileSync(join(main, 'Home.swift'), '1\n');
  run(main, 'git', 'add', '-A'); run(main, 'git', 'commit', '-q', '-m', 'First');
  const base = run(main, 'git', 'rev-parse', 'HEAD');
  const wt = join(temp(), 'wt');
  run(main, 'git', 'worktree', 'add', '-q', '-b', 'wt', wt);
  writeFileSync(join(wt, 'Detail.swift'), 'struct Detail {}\n');
  writeFileSync(join(wt, 'App.xcodeproj', 'project.pbxproj'), project(['App.swift', 'Home.swift', 'Detail.swift']));
  assert.equal(sameBuildInputs(wt, base, undefined, main), true, 'a file added');
  writeFileSync(join(wt, 'App.xcodeproj', 'project.pbxproj'), project(['App.swift', 'Home.swift', 'Detail.swift'], { setting: 'OTHER_LDFLAGS = "-ObjC";' }));
  assert.equal(sameBuildInputs(wt, base, undefined, main), false, 'a setting changed');
  writeFileSync(join(wt, 'App.xcodeproj', 'project.pbxproj'), project(['App.swift', 'Home.swift'], { phase: 'sh evil.sh' }));
  assert.equal(sameBuildInputs(wt, base, undefined, main), false, 'a script phase changed');
});
