// tools/pc-tools.js: tools that use the Desktop helper on the user's computer. Tier: pc.
// Every command goes through the helper, which blocks shells and asks for approval. Nothing here runs by itself.
(function (root) {
  'use strict';
  var T = root.Forge && root.Forge.tools; if (!T) return;
  function H() { return root.Forge.helper; }
  function plain(a, k) { var v = a[k]; if (typeof v !== 'string' || !v || /^-/.test(v) || /[\0\r\n]/.test(v)) throw new Error('bad value for ' + k); return v; }
  function opt(a, k) { return a[k] == null || a[k] === '' ? null : plain(a, k); }
  function installed(prog) { return async function () { var t = await H().call('/toolchains'); if (!t.tools[prog]) throw new Error(prog + ' is not installed'); }; }
  // file tools
  var fileChk = async function () { await H().call('/info'); };
  T.register({ id: 'fs.list', group: 'files', tier: 'pc', risk: 'read', title: 'List folder', desc: 'List files in a folder of the project (path relative to the allowed folder).', args: { path: 'string' }, keywords: ['list', 'files', 'folder', 'project', 'ملفات'], check: fileChk, run: function (a) { return H().call('/fs/list', { path: a.path || undefined }); } });
  T.register({ id: 'fs.read', group: 'files', tier: 'pc', risk: 'read', title: 'Read file', desc: 'Read a text file (max 1 MB).', args: { path: { type: 'string', required: true } }, keywords: ['read', 'open', 'file', 'code'], check: fileChk, run: function (a) { return H().call('/fs/read', { path: a.path }); } });
  T.register({ id: 'fs.write', group: 'files', tier: 'pc', risk: 'write', title: 'Write file', desc: 'Create or replace a text file. A backup is kept and Undo is available.', args: { path: { type: 'string', required: true }, content: { type: 'string', required: true } }, keywords: ['write', 'create', 'save', 'edit'], check: fileChk, run: function (a) { return H().call('/fs/write', { path: a.path, content: a.content }); } });
  T.register({ id: 'fs.undo', group: 'files', tier: 'pc', risk: 'write', title: 'Undo write', desc: 'Undo a file write using the undoId it returned.', args: { undoId: { type: 'string', required: true } }, check: fileChk, run: function (a) { return H().call('/fs/undo', { undoId: a.undoId }); } });
  T.register({ id: 'fs.search', group: 'files', tier: 'pc', risk: 'read', title: 'Search text', desc: 'Find text inside project files (case-insensitive).', args: { query: { type: 'string', required: true }, path: 'string' }, keywords: ['search', 'find', 'grep', 'where'], check: fileChk, run: function (a) { return H().call('/fs/search', { query: a.query, path: a.path || undefined }); } });
  T.register({ id: 'pc.toolchains', group: 'project', tier: 'pc', risk: 'read', title: 'Installed tools', desc: 'Which compilers and tools are installed on the computer (python, node, gcc, dotnet, cargo, go, java, godot...).', args: {}, keywords: ['installed', 'compiler', 'toolchain', 'version', 'setup'], check: fileChk, run: function () { return H().call('/toolchains'); } });

  // command presets: a fixed program with checked arguments
  function cmd(id, group, risk, title, desc, spec, prog, build, kw) {
    T.register({ id: id, group: group, tier: 'pc', risk: risk, title: title, desc: desc, args: Object.assign({ project: 'string' }, spec), keywords: kw || [], check: installed(prog),
      run: async function (a) { return H().run(prog, build(a), a.project || undefined, a.timeout, { fromContent: a.fromContent }); } });
  }
  T.register({ id: 'pc.exec', group: 'project', tier: 'pc', risk: 'run', title: 'Run a program', desc: 'Run one program with arguments in the project folder. You approve each command. Shells are blocked.', args: { program: { type: 'string', required: true }, args: 'string[]', project: 'string' }, keywords: ['run', 'command', 'execute', 'program'],
    run: function (a) { return H().run(plain(a, 'program'), a.args || [], a.project || undefined, undefined, { fromContent: a.fromContent }); } });
  // git
  cmd('git.status', 'git', 'read', 'Git status', 'Show changed files.', {}, 'git', function () { return ['status', '--short', '--branch']; }, ['git', 'status', 'changes']);
  cmd('git.diff', 'git', 'read', 'Git diff', 'Show uncommitted changes.', {}, 'git', function () { return ['diff', '--stat', '--patch', '--no-color']; }, ['git', 'diff', 'review']);
  cmd('git.log', 'git', 'read', 'Git log', 'Show the last 15 commits.', {}, 'git', function () { return ['log', '--oneline', '-15']; }, ['git', 'history']);
  cmd('git.branch', 'git', 'read', 'Git branches', 'List branches.', {}, 'git', function () { return ['branch', '-vv']; }, ['git', 'branch']);
  cmd('git.add_all', 'git', 'run', 'Git add all', 'Stage all changes.', {}, 'git', function () { return ['add', '-A']; }, ['git', 'stage']);
  cmd('git.commit', 'git', 'run', 'Git commit', 'Commit staged changes with a message.', { message: { type: 'string', required: true } }, 'git', function (a) { return ['commit', '-m', plain(a, 'message').slice(0, 200)]; }, ['git', 'commit']);
  cmd('git.init', 'git', 'run', 'Git init', 'Start a git repository.', {}, 'git', function () { return ['init']; }, ['git', 'init']);
  // python
  cmd('python.run', 'python', 'run', 'Run Python file', 'Run a Python file.', { file: { type: 'string', required: true }, args: 'string[]' }, 'python', function (a) { return [plain(a, 'file')].concat(a.args || []); }, ['python', 'run', 'py', 'script']);
  cmd('python.test', 'python', 'run', 'Python tests', 'Run pytest.', {}, 'pytest', function () { return ['-q', '-x']; }, ['python', 'test', 'pytest']);
  cmd('python.lint', 'python', 'read', 'Python lint (ruff)', 'Check Python code with ruff.', { path: 'string' }, 'ruff', function (a) { return ['check', opt(a, 'path') || '.']; }, ['python', 'lint', 'ruff', 'review']);
  cmd('python.format', 'python', 'write', 'Python format (ruff)', 'Format Python code with ruff.', { path: 'string' }, 'ruff', function (a) { return ['format', opt(a, 'path') || '.']; }, ['python', 'format']);
  cmd('python.compile', 'python', 'read', 'Python syntax check', 'Check that Python files compile.', { path: 'string' }, 'python', function (a) { return ['-m', 'compileall', '-q', opt(a, 'path') || '.']; }, ['python', 'syntax', 'compile']);
  // node / js / ts
  cmd('node.run', 'node', 'run', 'Run Node file', 'Run a JavaScript file with Node.', { file: { type: 'string', required: true }, args: 'string[]' }, 'node', function (a) { return [plain(a, 'file')].concat(a.args || []); }, ['node', 'javascript', 'js', 'run']);
  cmd('node.check', 'node', 'read', 'JS syntax check', 'Check that a JavaScript file parses.', { file: { type: 'string', required: true } }, 'node', function (a) { return ['--check', plain(a, 'file')]; }, ['javascript', 'syntax', 'check']);
  cmd('node.test', 'node', 'run', 'Node tests', 'Run the built-in node test runner.', {}, 'node', function () { return ['--test']; }, ['node', 'test']);
  cmd('npm.test', 'node', 'run', 'npm test', 'Run npm test.', {}, 'npm', function () { return ['test']; }, ['npm', 'test']);
  cmd('npm.run', 'node', 'run', 'npm run script', 'Run an npm script by name.', { script: { type: 'string', required: true } }, 'npm', function (a) { return ['run', plain(a, 'script')]; }, ['npm', 'build', 'script']);
  cmd('npm.install', 'node', 'run', 'npm install', 'Install packages from package.json (downloads, asks you first).', {}, 'npm', function () { return ['install']; }, ['npm', 'install', 'packages']);
  cmd('npm.audit', 'node', 'run', 'npm audit', 'Check packages for known problems.', {}, 'npm', function () { return ['audit', '--omit=dev']; }, ['security', 'audit', 'npm']);
  // C / C++
  cmd('gcc.build', 'cpp', 'run', 'Build C (gcc)', 'Compile C files with gcc.', { files: { type: 'string[]', required: true }, out: { type: 'string', required: true } }, 'gcc', function (a) { return a.files.map(function (f) { return plain({ f: f }, 'f'); }).concat(['-O2', '-Wall', '-Wextra', '-o', plain(a, 'out')]); }, ['c', 'gcc', 'build', 'compile']);
  cmd('gpp.build', 'cpp', 'run', 'Build C++ (g++)', 'Compile C++ files with g++.', { files: { type: 'string[]', required: true }, out: { type: 'string', required: true }, std: 'string' }, 'g++', function (a) { return a.files.map(function (f) { return plain({ f: f }, 'f'); }).concat(['-std=' + (/^c\+\+(11|14|17|20|23)$/.test(a.std || '') ? a.std : 'c++17'), '-O2', '-Wall', '-Wextra', '-o', plain(a, 'out')]); }, ['c++', 'cpp', 'g++', 'build', 'compile']);
  cmd('clang.build', 'cpp', 'run', 'Build C/C++ (clang)', 'Compile files with clang.', { files: { type: 'string[]', required: true }, out: { type: 'string', required: true } }, 'clang', function (a) { return a.files.map(function (f) { return plain({ f: f }, 'f'); }).concat(['-O2', '-Wall', '-o', plain(a, 'out')]); }, ['clang', 'build']);
  cmd('cmake.configure', 'cpp', 'run', 'CMake configure', 'Configure a CMake project into the build folder.', {}, 'cmake', function () { return ['-S', '.', '-B', 'build']; }, ['cmake', 'configure', 'c++']);
  cmd('cmake.build', 'cpp', 'run', 'CMake build', 'Build the CMake project.', {}, 'cmake', function () { return ['--build', 'build', '--parallel']; }, ['cmake', 'build', 'c++']);
  // C#
  cmd('dotnet.build', 'csharp', 'run', 'dotnet build', 'Build a C# project.', {}, 'dotnet', function () { return ['build', '--nologo']; }, ['c#', 'csharp', 'dotnet', 'build']);
  cmd('dotnet.test', 'csharp', 'run', 'dotnet test', 'Run C# tests.', {}, 'dotnet', function () { return ['test', '--nologo']; }, ['c#', 'csharp', 'dotnet', 'test']);
  cmd('dotnet.run', 'csharp', 'run', 'dotnet run', 'Run a C# project.', {}, 'dotnet', function () { return ['run', '--nologo']; }, ['c#', 'csharp', 'dotnet', 'run']);
  cmd('dotnet.format', 'csharp', 'write', 'dotnet format', 'Format C# code.', {}, 'dotnet', function () { return ['format']; }, ['c#', 'csharp', 'format']);
  cmd('dotnet.new', 'csharp', 'write', 'dotnet new', 'Create a new C# project (console, classlib, xunit, web).', { template: { type: 'string', required: true }, name: { type: 'string', required: true } }, 'dotnet', function (a) { if (!/^(console|classlib|xunit|web|webapi|blazor|worker)$/.test(a.template)) throw new Error('template not allowed'); return ['new', a.template, '-n', plain(a, 'name')]; }, ['c#', 'csharp', 'new', 'project']);
  // Rust, Go, Java
  ['build', 'test', 'check', 'clippy', 'fmt', 'run'].forEach(function (c) { cmd('cargo.' + c, 'rust', c === 'fmt' ? 'write' : 'run', 'cargo ' + c, 'Run cargo ' + c + '.', {}, 'cargo', function () { return [c]; }, ['rust', 'cargo', c]); });
  ['build', 'test', 'vet', 'fmt', 'run'].forEach(function (c) { cmd('go.' + c, 'go', c === 'vet' ? 'read' : c === 'fmt' ? 'write' : 'run', 'go ' + c, 'Run go ' + c + '.', {}, 'go', function () { return c === 'fmt' ? ['fmt', './...'] : c === 'run' ? ['run', '.'] : [c, './...']; }, ['go', 'golang', c]); });
  // game dev (Godot is free and open source; the executable must be named godot and be on PATH)
  cmd('godot.check', 'gamedev', 'read', 'Godot script check', 'Check a GDScript file for errors with Godot (headless).', { file: { type: 'string', required: true } }, 'godot', function (a) { return ['--headless', '--check-only', '--script', plain(a, 'file')]; }, ['godot', 'game', 'gdscript']);
  cmd('godot.run_script', 'gamedev', 'run', 'Godot run script', 'Run a GDScript tool script headless.', { file: { type: 'string', required: true } }, 'godot', function (a) { return ['--headless', '--script', plain(a, 'file')]; }, ['godot', 'game']);
  cmd('godot.import', 'gamedev', 'run', 'Godot import', 'Import project assets headless.', {}, 'godot', function () { return ['--headless', '--import']; }, ['godot', 'game', 'import']);
  cmd('godot.export', 'gamedev', 'run', 'Godot export', 'Export a game with a preset name defined in export_presets.cfg.', { preset: { type: 'string', required: true }, out: { type: 'string', required: true } }, 'godot', function (a) { return ['--headless', '--export-release', plain(a, 'preset'), plain(a, 'out')]; }, ['godot', 'game', 'export', 'build']);
  // media + local models + search
  cmd('ffmpeg.convert', 'media', 'run', 'ffmpeg convert', 'Convert a media file (input to output).', { input: { type: 'string', required: true }, output: { type: 'string', required: true } }, 'ffmpeg', function (a) { return ['-y', '-i', plain(a, 'input'), plain(a, 'output')]; }, ['video', 'audio', 'convert', 'ffmpeg', 'gif']);
  cmd('ollama.list', 'models', 'read', 'Local models', 'List models installed in Ollama on this computer.', {}, 'ollama', function () { return ['list']; }, ['ollama', 'model', 'local']);
  cmd('rg.search', 'files', 'read', 'Fast search (ripgrep)', 'Search the project with ripgrep.', { query: { type: 'string', required: true } }, 'rg', function (a) { return ['--no-heading', '--line-number', '--max-count', '5', '--max-columns', '200', '-e', plain(a, 'query'), '.']; }, ['search', 'find', 'ripgrep']);
})(typeof globalThis !== 'undefined' ? globalThis : this);
