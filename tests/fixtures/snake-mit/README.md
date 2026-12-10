# Vendored snake, for the positive control

`PLAY.html` is `PLAY.html` from https://github.com/kianPk/neon-serpent at commit
`7f76f4042a`, fetched unmodified on 2026-12-10 (11,615 bytes). `LICENSE` is that
repository's MIT licence, Copyright (c) 2026 Kian Zarandi.

It is here so the game acceptance check can be shown to pass a real third-party
game, in this repository, without a network fetch at test time. `.github/workflows/game-loop.yml`
used to fetch the same file at the same commit inside the job; it now copies this
copy, so the control and the workflow judge the same bytes.

`tests/browser/game-check-control.test.js` is the reader. The game is not our code,
so it is judged in `--asset` mode: it must load, draw, start, run and answer the
arrow keys, and it is not asked for our `window.__game.state()` hook.
