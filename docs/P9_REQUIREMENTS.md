# P9 requirements note: what Forge needs on a Windows machine

This is the requirements note P9 asks for, written against the machine the user actually has (`docs/LOCAL_MACHINE.md`) and the
portable-folder decision (`ADR-P9-01`). Every line says whether it is measured or expected; nothing here is claimed from a
Windows run, because no Windows run has happened yet.

## The machine it is for

| | |
|---|---|
| Model | HP ProDesk 400 G7 |
| CPU | Intel Core i5-10500, 3.10 GHz, 6 cores |
| RAM | 12.0 GB (11.8 GB usable) |
| Graphics | Intel UHD 630 integrated, no discrete GPU |
| Disks | 932 GB HDD and 119 GB SSD, 210 GB used in total |
| OS | Windows, 64-bit, domain-joined, reports itself as monitored by Windows Security |

## What the app needs

- **Operating system.** Windows 10 22H2 or newer, 64-bit. Expected, not measured: the app is a web page and the browser is the
  runtime, so the real requirement is the browser's.
- **Browser.** A current Chrome or Edge. The app needs ES modules, WebAssembly, IndexedDB and `localStorage`, all of which every
  current version has. **The minimum version is unverified**: nothing has been run on Windows yet, and the Linux Chrome used for
  every measurement is not a Windows browser.
- **Disk.** The folder is 3.5 MB (79 files, measured when it was built). The user's work is not in the folder; it lives in the
  browser profile, and its size grows with the project. A backup copy measures about 1.31x the project size, measured once on a
  small project and quoted as an estimate.
- **RAM.** A browser tab. No local model is needed, wanted or installed (`ADR-P7-10`); the free cloud model does the work, so
  there is no multi-gigabyte model and no CPU-bound inference on this machine.
- **GPU.** Not needed for anything P9 ships.
- **Administrator rights.** None. Nothing installs, nothing registers, no service or scheduled task is created
  (`ADR-P9-01`, measured: the launcher is two lines and only opens the page).
- **Network.** One outbound HTTPS connection to the provider chosen in Settings. No CDN, no telemetry, no local server. Measured:
  the app boots and says "no provider set up" with the browser fully offline.
- **Runtimes.** None. No Python, no Node, no .NET, no database server: the SQLite engine is a wasm asset inside the folder.
- **Sandbox prerequisites.** None for the portable folder. The OS sandbox adapter in the P5 design is deferred to a desktop shell
  (ADR-P5-06) and the portable folder does not have one; what it has instead is the browser's own tab isolation.

## What is not satisfied by this route

- **A real SQLite file on disk.** The store is wasm SQLite inside the browser profile, not a `.db` file the user can open with
  another program. A desktop shell would change that; the portable folder does not.
- **An OS-level sandbox.** As above: the browser sandbox is the isolation, and it is not the one the P5 design describes.
- **Running with no network at all.** The app opens, but it cannot answer a model. That is stated in the folder's README rather
  than papered over.

## The first run on his machine is the test

Nothing in this note turns into a fact until the folder is opened on that PC. The first run answers three questions this box
cannot: whether the domain policy allows opening a local `html` file, whether Edge or Chrome there behaves like the Linux Chrome
used here, and whether a real provider call works from a `file://` origin.
