# HANDOFF

**Updated:** 2026-12-01 · **Branch:** main · **Base:** 44610169 · **Tree:** uncommitted preset edits and deletions, untracked `output_atk/` and `presets/krea2_lustify_char.json`, stash@{0} (all the operator's, leave alone)

## State
Scoped, not started: render on the laptop peer (g18) while the desktop 5090 trains, for Generate and Checkpoint Compare.
Second candidate, after that: training-preview offload to the peer, modeled on Fizgig.

## Done this session
- Compare layout: loss chart, checkpoint list and picks show before a reference is chosen; flat-loss runs get Low confidence badges instead of Recommended (`fd002927`)
- Trigger words match whole tokens only (`zchar` and `zchar_name` are distinct) across prompt_utils, dataloader DOP/D-OPSD swaps, SDTrainer, embedding, clip-vision adapter, compare.ts, clean_captions (`44610169`)
- Desktop and laptop UIs rebuilt on `44610169`
- Read-only review of Fizgig (`F:\fizgig`, `src/fizgig/web/helpers.py`): it offloads training previews to helper installs, not Studio/Royale renders

## Open: laptop renders (about 1.5 to 2.5 days)
1. Laptop prep (operator's go needed): set MODELS_PATH on the laptop ATK (`S:\ai-toolkit`) to an S: folder and place the Krea 2 base there. Today it is unset, so an engine would download into the default HF cache on C:. Loading from `E:\models` over SMB works but is a large read per engine start.
2. Remote engine lifecycle: from the desktop, create/start/stop an `inference` job on the peer through the peer API (`/api/jobs`, start, queue start), like `upsertRemoteJob` but with no dataset staging or mirroring (`startRemoteJob` in `startJob.ts:207` is wrong for engines).
3. Engine stays bound to 127.0.0.1 on the laptop. The desktop reaches it through the laptop's own `/api/inference/*` proxy with the peer Bearer token. Do not bind the engine to the LAN: the peer's `/api/files/` is public for reads and would expose `engine.json`'s token.
4. Cross-peer resolution: `ui/src/server/inferenceEngine.ts` `listEngines` also queries each peer's `/api/inference/status` (2 s cache, away after 3 misses). `EngineHandle` gains optional `peerId`; `app/api/inference/[...path]/route.ts` and `engineFetch` forward to the peer when set.
5. Render path (`ui/src/server/compareRun.ts`): pass LoRA paths as-is (the laptop maps `E:` to the desktop's E: share, so paths match); check existence, else upload through the engine's `/assets`. Fetch results via `/outputs/<rel>` instead of local `fs.copyFile` (line 77). Force `low_vram: true` in the model block only for peer renders; desktop jobs and presets keep low_vram off.
6. UI and guards: engine picker (5090 / G18) on Generate and Compare; refuse the peer while it trains a peer job (Fizgig `submit`, helpers.py:251); warn about a local engine on GPU 0 while the 5090 trains; warn when the peer's commit differs.

## Open: other Fizgig ideas, ranked
1. Preview offload (high, 2 to 3 days): trainer writes rounds (EMA LoRA, encoded prompts, job.json) for the peer when a heartbeat note is fresh, falls back to local after 60 s (Fizgig `families/train.py:405`, helpers.py 950 to 1215)
2. Ship encoded prompts (`conds.pt`) with rounds so the 16 GB laptop needs no text encoder (half a day, pairs with 1)
3. Peer build/commit match check (1 to 2 h)
4. Check picture: same render on both GPUs compared by PSNR (half a day)
5. Peer health loop every 4 s, 3-miss tolerance, busy/ready state (2 to 3 h, part of laptop step 4)
6. Low value: resumable chunked upload, upload-ahead, GPU by UUID

## Decisions
- Do not copy Fizgig's password/cookie/CSRF auth (ATK Bearer token is simpler), LAN auto-discovery, pod code, or training share (epoch split across GPUs would be link-bound over SMB/Tailscale, and is experimental in Fizgig)
- Peer jobs keep refusing multi-folder datasets (decided 2026-10-12)

## Traps
- Laptop `D:` is the desktop's D: share; never start an ATK from `D:\ai-toolkit` on the laptop (shared DB). Laptop ATK is `S:\ai-toolkit`
- Laptop build takes about 12 minutes
- npm cache on both machines still defaults to C:; any `npm install` writes there until redirected
- No writes to C:, no .bak files, never touch `_Archive` or IRL dataset folders
- No training while ComfyUI or Swarm's Comfy backend is on the same GPU
- Rebuild: `scripts\stop_aitk.ps1` (no -All), `npm run build` in ui, then `start-detached.bat`
- Ghost policy: real run, dataset and character names stay out of code, docs and commits

## Verify
```powershell
cd ui
node --import ./tests/register.mjs --test tests/royalCandidates.test.mjs tests/checkpointCompare.test.mjs
npx tsc --noEmit
```