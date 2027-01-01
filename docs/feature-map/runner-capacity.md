# Factory runner capacity: load-driven runner pool per host

[Overall index](../09_feature-map.md) / [factory-ci runbook](../../shared/runbooks/factory-ci.md) / [contract](../../lib/factory/deployment-contract.mjs) / [current state](../factory-current-state.md) / [setup](setup.md) / [CI](ci-distribution.md)

Why: on 2026-11-08 the Owner directed parallel CI on existing factory hardware, then (11:1x JST) "decide the parallelism dynamically from real load, Mac too, minimum 1; CPUs dynamic too". The fixed design of the same morning (Rabbit 2 / Fox 3 instances, one pinned CPU set each, CPUs 0-7 reserved) is replaced: each seat keeps a POOL of registered runner instances under the SAME host label and the SAME dedicated non-admin principal, and ONE scaler per host decides from measured CPU idle, run-queue load (where the seat sets a limit) and available memory how many listeners run (1 to pool size). No CPU affinity except the per-job CPU budgets of the two Fox seats (below); elsewhere every job sees all CPUs (`os.availableParallelism()`); every job runs at low priority, so the Owner's interactive work wins and also lowers the measured idle, which stops further scale-up.

## Pool (source of truth: `FACTORY_RUNNERS[]` in `lib/factory/deployment-contract.mjs`)

| Seat label | Pool (instances, roots) | Basis | `jobGiB` / `reserveGiB` / `maxLoadPerCpu` / `maxRunning` / `maxIdle` |
| --- | --- | --- | --- |
| `linux-workstation` (Rabbit, 24 logical, 60 GiB) | `factory-linux-rabbit-u`..`-u5`, `/home/factory-runner/actions-runner`, `-2`..`-5` | ~4 GiB largest job sample | 4 / 4 / none / pool / none |
| `fox-linux` (WSL2 on Fox, 30 vCPU / 24 GB cap) | `factory-linux-fox-u`..`-u6`, `/home/factory-runner/actions-runner`, `-2`..`-6` | see "Second Linux seat" and "Linux per-job CPU block" | 3 / 2 / none / 6 (`cpusPerJob` 5) / none |
| `windows-native` (Fox, 32 logical, 61.6 GB) | `factory-windows-fox-u`..`-u8`, `C:\actions-runner-dotagents-u`, `-u2`..`-u8` | 1.86 GB private max per Lattice job (09:50-10:40 JST); reserve 12 GiB because the Owner's workloads page the host (see "Fox memory reserve"; per-job CPUs: see "Fox per-job CPU budget" | 3 / 12 / none (Windows has no load average) / 4 (`cpusPerJob` 8) / 1 |
| `macos-native` (Mac M5, 10 logical, 24 GB, Owner laptop) | `factory-macos-m5-u`..`-u3`, `/Users/factory-runner/actions-runner`, `-2`, `-3` | one Lattice job tree 1.32 GB RSS (14:1x JST); laptop with swap in use, so 6 GiB stays for the Owner. Load: see "Mac load gate"; concurrency: see "Mac concurrency cap" | 3 / 6 / 1.0 / 1 / none |

Pool size is only a ceiling; `maxRunning` (optional) lowers it without unregistering instances. `maxIdle` (optional) stops a `reconnect` while that many listeners are already idle: see "Reconnect after a job". The first instance keeps the existing name and root, so the existing registration and credentials stay.

Mac load gate (2026-11-08 18:0x JST, Shiratsuru/Snow): the first natural Mac pair (17:34-17:54 JST) failed two Lattice latency tests (1000 ms daemon identity probe, 5000 ms beforeEach) while the Mac's 1-minute load average was 50-520 on 10 CPUs (Nextcloud FileProvider, fileproviderd, Spotlight, media analysis, ESET). The scaler had started u3 at CPU idle 0.349 because background-QoS daemons queue on the efficiency cores while the performance cores show idle; idle alone does not show the queue. A second/third Mac job therefore also needs the 1-minute load average per logical CPU <= 1.0 (no run queue on average). Sample 17:59 JST with one job: load 50-60, idle 0.06-0.10 → hold. Linux/Windows keep idle + memory only.

Mac concurrency cap (2026-11-13 JST, Shiratsuru decision from Xuan's analysis and Dorothy's host readback): rule **max 1 concurrent `macos-native` runner on MacBook-Air; reason CPU contention 2026-11-13; reopen if Mac queue wait becomes the bottleneck.** Lattice full runs on u2 + u3 (15:19-15:42Z 11-12) failed together on fixed timing windows: CPU idle 0.505 → 0.01, load per CPU ~2.1 on 10 CPUs; no fd limit was near (`kern.num_files` 5.4 % of `kern.maxfiles`, ≤ 41 fds per node process). Over 63 Mac full jobs 11-08..11-12 overlapped jobs failed 29 % vs 15 % solo. The load gate samples only at start (u3 started at load per CPU 0.54 while one suite ran), so it cannot prevent the overlap; the scaler cannot know which job a listener will receive. Contract `maxRunning: 1`; u2/u3 stay registered and take turns job by job. Rollback: drop `maxRunning` (pool 3).

Fox per-job CPU budget (2026-11-14 JST, Owner ruling): rule **each `windows-native` job runs on one 8-CPU block of Fox's 32 logical CPUs, at most 4 jobs at once (32 / 8); reason CPU oversubscription 2026-11-14.** At 05:18-05:43Z 3-4 full Windows suites from different repos ran at once (aiterm-mcp on u6, Throughline on u, Lattice on u7 and u2). With no CPU limit each suite sized itself to the whole host (`node --test` default `availableParallelism() - 1`; the job log shows `FACTORY_CI_JOBS=32`), so concurrent suites added contention, not throughput; Aiterm had 5 Windows-only timing failures (Elegg's read-only evidence), while runs with no other Fox job passed. Shiratsuru's first decision (max 1 concurrent, PR #41, not merged) was replaced by the Owner the same day: the promise is parallel CI, and one job using all 32 CPUs is the irregularity. Mechanism: the job-started hook sets the Runner.Worker's processor affinity (inherited by every step) to the block that overlaps the fewest other Runner.Workers, under a named mutex so simultaneous starts pick different blocks. Block choice on ties (2026-11-14 JST, Shiratsuru decision from Elegg's evidence, elegg-aiterm/w2): **least-loaded block by one per-CPU sample at job start; sample failure: highest index; reason Owner desktop load on the low CPUs 2026-11-14.** With lowest-index ties a lone job always got block 0 (0xFF) while CPUs 0-3 were 78-94 % busy from the Owner's Normal-priority desktop work (nikke, ESET, SearchIndexer, dwm) and CPUs 8-15 sat near 1 %; the BelowNormal job got little CPU (Aiterm full suite 802 s vs 484 s, 8 PTY timing failures, job 132377918670). Fewest overlap still decides first, so concurrent jobs keep separate blocks. Probe on Fox (Node v24.22.1): a process started under an 8-CPU affinity reports `availableParallelism()` 8 (`os.cpus().length` stays 32), so `FACTORY_CI_JOBS` and `node --test` follow the block. Contract `cpusPerJob: 8` (hook default) and `maxRunning: 4`. No Owner-reserved CPUs: BelowNormal priority keeps the Owner's work first. Rollback: previous hook (no affinity) and config (no `maxRunning`), task restart while idle.

Fox memory reserve (2026-11-08 18:5x JST, Shiratsuru decision): Lattice windows jobs failed on 5000/1000 ms timeouts 08:57-09:43Z, the first one alone on fox-u. CPU was not the limit (29-45 % busy, queue 0-3, idle 0.763 at the only scale-up), memory was: available 2.2-5.7 GB of 61.6, hard page reads up to 4.3k/s, disk time up to 214 % while the Owner's ComfyUI held ~45 GB private. The scaler had started u2 at 7.24 GiB (3 + 4). reserveGiB 4 → 12, so a 2nd Fox job needs >= 15 GiB available.

Mac work folder: Spotlight indexed the runner roots, `_work` and `RUNNER_TEMP` (`_work/_temp`) (root `mdfind -name` hits, 18:0x JST). `.metadata_never_index` is not honored for folders on macOS 27 (probe: still indexed); a folder named `*.noindex` is excluded with all descendants (probe: control 1 hit, `.noindex` 0, nested 0). The Mac roots therefore use work folder `_work.noindex` (`.runner` `workFolder`; new registrations `--work _work.noindex`), which also moves `RUNNER_TEMP` and the tool cache. `.path` (2026-11-08 18:4x JST): `config.sh` rewrites `.path` from its own environment, and the apply scripts run it with a minimal PATH, so Mac u2/u3 lost `/opt/homebrew/bin` (dotagents CI on u3: `node: command not found`; Lattice uses the factory node and passed) and Rabbit u2..u5 lost `/usr/local/bin` (ollama only). The scaler starts each listener with its root's `.path`, so the apply scripts copy the first root's `.path` to every pool root after registration. The roots' static `bin`/`externals` stay indexed (written only on runner update); moving the roots would need re-registration.

## Rootless Docker for Rabbit jobs (2026-11-22)

Why: License-DB run 44951824444 (`docker-check`: buildx `test` target for amd64 and arm64 via qemu, then a GHCR publish) and OLTranslator run 44953408774 job 136996124277 (`docker build -f server/Dockerfile server` on `factory-linux-rabbit-u5`) failed with `permission denied` on `/var/run/docker.sock`; npm ci and the tests passed. Rule (Shiratsuru decision, task `ci-rabbit-docker/d1`): **`factory-runner` never joins the `docker` group; its jobs use a rootless Docker daemon owned by `factory-runner`.** The group would be host root for every job, and runner group 1 also serves public repos; the principal is deliberately group-less (`ensure_github_actions_runner` refuses extra groups), runs the runner/scaler unit with `NoNewPrivileges` and no capabilities, and that stays.

- Daemon: `factory-runner-dockerd.service` (own unit, `User=factory-runner`, `ExecStart=<Engine's dockerd-rootless.sh> --host unix:///run/factory-runner-docker/docker.sock --exec-opt native.cgroupdriver=cgroupfs`). `newuidmap`/`newgidmap` are setuid, so this unit cannot set `NoNewPrivileges`; that is why it is a separate unit and the runner/scaler unit is unchanged. `RuntimeDirectory=factory-runner-docker` (0700, owned by `factory-runner`) holds the socket, so no other user reaches it. `Nice=10` and `CPUWeight=20` as the scaler unit: build work runs in this cgroup, not the scaler's, and must also yield to the Owner. **No per-container limits (2026-11-22, Shiratsuru decision after Trina's d2 apply on Rabbit):** the daemon's automatic systemd cgroup driver needs a user session (`user-<uid>.slice`), which `factory-runner` does not have, so every `docker run`/`buildx` failed with `open /sys/fs/cgroup/user.slice/user-1001.slice/cgroup.controllers: no such file`. The unit therefore passes `--exec-opt native.cgroupdriver=cgroupfs`; the daemon then runs rootless without cgroups (`docker info` reports the driver as `none`), so `--memory`/`--cpus` on a container have no effect. Containers stay inside this unit's cgroup, so the unit's `Nice`/`CPUWeight` bound them together against the Owner's work (not against each other). Image and container data live under `/home/factory-runner/.local/share/docker` (same disk as the pool roots; growth is unmanaged, see "Unconfirmed").
- Engine and packages: the installed Engine is kept, never replaced (2026-11-22, Shiratsuru d2b: Rabbit, Ubuntu 26.04, runs Ubuntu's `docker.io` 29.1.3 with containerd 2.2.2, runc 1.4.0 and uidmap; no `docker-ce`, no download.docker.com source; others use that Engine). The rootless pieces come from the Engine's own origin and the launcher is chosen by the installed Engine: **`docker.io`** → Ubuntu's `rootlesskit` (2.0.2 in resolute) and `docker-buildx`, launcher `/usr/share/docker.io/contrib/dockerd-rootless.sh` (shipped by `docker.io`; checked on packages.ubuntu.com resolute file lists, the plain `/usr/bin/dockerd-rootless.sh` does not exist there); **`docker-ce`** → `docker-ce-rootless-extras` pinned to the installed version, launcher `/usr/bin/dockerd-rootless.sh`. Both: `uidmap`, `slirp4netns` and, for arm64, the static qemu (`qemu-user-static`; on Ubuntu 26.04 that name is virtual, provided by `qemu-user-binfmt`, so the apply installs that one when the archive has it). Only what is missing is installed, with `apt-get install --no-remove`. Before any change every missing piece must have an apt candidate (one `apt-get update` index refresh if not); otherwise the apply stops naming each piece, and it stops likewise when `docker.io` lacks its launcher or neither Engine is installed. `factory-runner` gets a 65536-id `/etc/subuid` and `/etc/subgid` range after the existing ones if it has none. Ubuntu 24.04+ with `kernel.apparmor_restrict_unprivileged_userns=1` also gets the AppArmor profile Docker documents for `/usr/bin/rootlesskit` (`userns,`), written only if no profile under `/etc/apparmor.d` already names that path, and marked for rollback.
- Jobs: every pool root's `.env` gets exactly one `DOCKER_HOST=unix:///run/factory-runner-docker/docker.sock` and exactly one `HOME=<root>/home` (below). The Listener reads `.env` as `KEY=VALUE` lines when it starts (actions/runner `Program.LoadAndSetEnv`) and jobs inherit it, so it works with the scaler starting `Runner.Listener` directly. Already running listeners keep the old environment until they restart, so the apply stops idle listeners; the scaler starts them again (minimum 1, then on load).
- arm64: the host registers `qemu-aarch64` binfmt with the F (fix-binary) flag; the kernel opens the interpreter at registration, so containers inside the rootless user namespace run arm64 binaries without a qemu copy and without `docker/setup-qemu-action` (`--privileged`). The packaged flags are kept; F is added in `/etc/binfmt.d/qemu-aarch64.conf` only when missing.
- Other products are unaffected: no group, no `/var/run/docker.sock` change, the rootful `docker.service` keeps serving the Owner's user. Workflow changes in License-DB and OLTranslator are their owners'.

Runner umask and host packages (2026-11-22 JST, Shiratsuru request from Mihara's grok-build-desktop-kitepon PR#13, run 44969879517): (1) **Mac jobs run under umask 022 (LaunchDaemon `Umask` 18), as GitHub-hosted runners do.** The plist had `Umask` 63 (077) since the scaler swap; dotagents records no reason for it (no doc, ADR or commit message explains 077; the plist took over the old per-runner daemon's settings), so it is changed. Symptom: `test/codex-managed-installer` was created with mode 0700 instead of 0755. The pool roots stay private because the apply creates them under an explicit `umask 077`, and files the runner writes with explicit modes (credentials) are unaffected. A process keeps the umask it started with and adopted listeners outlive the scaler, so the apply also stops idle listeners (never with a Worker running); the scaler starts them again under 022. (2) **Rabbit gets host packages for GUI integration tests and Linux app packaging**: `xvfb xauth xdotool squashfs-tools desktop-file-utils apparmor` and `libfuse2t64` (`libfuse2` below Ubuntu 24.04), added by the Linux root phase for the `linux` variant only (never `server`). The runner principal is unchanged (no groups, NoNewPrivileges, no capabilities), which is why jobs cannot apt-get them. (3) Mac Homebrew locks: the runner principal is a non-admin user and `/opt/homebrew` belongs to the admin owner, so `brew install` from a job fails on `/opt/homebrew/var/homebrew/locks` by design. Jobs may use what is installed (`/opt/homebrew/bin` is on the PATH) but never install host packages; a tool a product needs is added by a host apply, named per product.

## Per-root HOME (Rabbit, 2026-11-22)

Why: all Rabbit pool roots are one user, so they shared one HOME. Two jobs of one run (forklore main run 45008673706) started `pnpm/action-setup` in the same second on `factory-linux-rabbit-u5` and `-u3`; both wrote `/home/factory-runner/setup-pnpm`, and `e2e-db` died with `ERR_PNPM_ENOENT`. Any tool that writes under `~` races across concurrent jobs. Rule (Shiratsuru decision, `ci-peer-channel-queue/o6b`): **each pool root has its own HOME, `<root>/home` (0700, owned by factory-runner), written to that root's `.env` next to `DOCKER_HOST`; repos add no per-workflow workarounds.**

- Which pools: the race needs more than one job at once under one user. **Rabbit** (`maxRunning` = pool of 5): fixed here. **Mac** (`maxRunning: 1`, u2/u3 stay registered): one job at a time, so no race; if the cap is ever lifted the same `.env` HOME applies. **Fox** (Windows, up to 4 concurrent jobs under one profile): the same class of race exists (shared `USERPROFILE`/`APPDATA`), but a Windows profile is not moved by an environment variable alone (many tools ask the shell for the known folder), so it is not done here and needs its own decision.
- Unaffected: the rootless daemon's own `HOME=/home/factory-runner` comes from its unit, not from any `.env`, so its data stays under `/home/factory-runner/.local/share/docker`. The job-side `docker`/`buildx` client needs only `DOCKER_HOST` (a system-wide plugin dir `/usr/libexec/docker/cli-plugins` on `docker.io`); a per-root `~/.docker` is created on first use and holds only client state.
- Consequences: each root's HOME starts empty, so caches (`~/.npm`, `~/.cache`, pnpm store, Playwright browsers) are per root and cold on first use, and use disk once per root (clean with the root's `_work`). Only `.gitconfig` and `.npmrc` are copied once from `/home/factory-runner` (never overwritten); every other dotfile there is listed by the apply, and a tool that needs one is added per root by a follow-up. `buildx` builders created by name live in the creating root's `~/.docker/buildx`; two roots using the same builder name now manage separate state against the one daemon. Tools that find their install by absolute path (the runner node, `/opt`, system packages, `.path`) are unaffected.
- A pool root created later copies the first root's `.env` (and its HOME line); rerun `bin/linux-factory-runner-docker.sh` after growing the pool, or the setup check fails on the shared HOME.

## Second Linux seat: `fox-linux` (2026-12-30)

Why: the Fox WSL2 distro `Ubuntu-24.04-ci` runs a `fox-linux` pool that was rendered by hand on 2026-12-29, and a reapply from dotagents must reproduce it. Host provisioning (distro, packages, `/etc/wsl.conf`, keepalive script and its folder, `/run/docker.sock` link) and runner registration stay with the host owners.

### Contract

| Item | `linux-workstation` | `fox-linux` |
| --- | --- | --- |
| Seat choice | `agentName` in `/home/factory-runner/actions-runner/.runner` (both hosts use the same paths; no argument). Unknown or unreadable: stop before changes | same |
| Apply principal | `kite` with sudo and `gh` | root inside the distro (needs the `sudo` binary); no `gh`, no token |
| Registration | the apply registers missing roots | never; any unregistered root stops the apply before changes. After a loss of the distro the CI host owner registers all six first |
| Scaler node | `/home/factory-runner/.local/bin/node` | `/usr/bin/node` |
| Scaler unit | derived from the first runner unit (`CPUWeight=20`) | `runner-linux.mjs:renderScalerUnit` (`CPUWeight=30`, `NoNewPrivileges=yes`, **no `PrivateTmp`**: job containers bind-mount `/tmp`) |
| Rootless dockerd unit | `renderDockerdUnit` | same text |
| arm64 binfmt and qemu | applied | skipped (arm64 jobs never run here) |
| Cache GC | none | `fox-docker-gc.timer` (1 h after boot, then every 6 h): builder prune keeping 40 GB; with no `Runner.Worker` also `image prune` of images **created** more than 24 h ago (a freshly pulled old base image goes too; accepted). `docker.sh --rollback` removes both units |
| Runner profile file | written (setup check reads it) | not written (dotagents setup never runs in this distro) |

Full unit texts are pinned in `tests/install/runner-linux.test.mjs`.

### Way in (`fox-linux`)

Root in the distro is reached only through `factory-runner`'s logon (the host owner's `provision.sh` hook). The script run there clones this public repository inside the distro (Windows checkouts are not visible: automount is off) and runs, as root, while no job runs:

1. `bin/linux-factory-runner-docker.sh`
2. `bin/linux-factory-runner-instances.sh`

The organization readback (runner names, status, labels) is done by the CI host owner from a host with `gh`.

### Function and data flow

| Function | Input | Output / state owned | Refusal / failure |
| --- | --- | --- | --- |
| `runner-linux.mjs` + `factory-runner-linux.mjs` | first root's `.runner`, contract | seat, pool roots, fox unit texts | no matching Linux seat: exit 2 |
| `linux-factory-runner-instances.sh` | seat | scaler file, config, unit; GC units (fox); pool roots and registration (workstation only) | Worker running: exit 3 before the unit swap |
| `linux-factory-runner-docker.sh [--rollback [--purge]]` | seat | dockerd unit, subuid/subgid, per-root `HOME` and `DOCKER_HOST` | Worker running: exit 3, nothing changed |
| `windows-factory-runner-task-entry.ps1` | optional `C:\ProgramData\fox-wsl-ci\wsl-ci-keepalive.ps1` | starts it once as `factory-runner`, **before** the registration pipe and the first-root check | absent: nothing. Start fails: line in `runner-scaler.log`, Windows pool runs on |
| `windows-factory-runner-instances.ps1` | organization runner list | restarts the task only with no Windows Worker and no busy `factory-linux-fox-*` | busy: exit 3 |

### State diagram (keepalive)

| From | Event | To |
| --- | --- | --- |
| task started | script present | keepalive running, scaler loop runs |
| task started | script absent or start fails | scaler loop runs; `fox-linux` is up only if the distro is |
| keepalive running | WSL exits | the script's own loop restarts it after 15 s |
| keepalive running | task restarted | new start; the script's mutex keeps one copy |
| keepalive running | the script itself exits | `fox-linux` can go offline until the next task start (Fox host owner restarts the task while idle) |

Protection of the hook (privilege escalation, secret exposure): the hook has no check of its own. The folder must not be writable by ordinary users, so that nobody can plant the script or a neighbour where it is absent. **The Fox host owner removes the `Users` create right on `C:\ProgramData\fox-wsl-ci`.**

## Linux per-job CPU block (`fox-linux`, 2027-01-01)

Why: at 14:11-14:16 JST on 2027-01-01 four `fox-linux` jobs each started 23 test processes (one per visible CPU minus one) on 24 CPUs and all four failed on time limits. A seat with `cpusPerJob` therefore pins each pool root to a fixed block by pool index. With 6 CPUs each, four jobs at once all passed (15:17-15:24 JST) and mostly waited rather than computed, so the seat runs 6 jobs on 5 CPUs each: `u` 0-4, `u2` 5-9, `u3` 10-14, `u4` 15-19, `u5` 20-24, `u6` 25-29. The scaler starts the listener under `/usr/bin/taskset -c`; the worker and every step inherit the affinity, and Node's `availableParallelism()` follows it. Job containers run under the rootless dockerd and are not pinned. Seats without `cpusPerJob` are unchanged; `windows-native` keeps its job-started hook.

The contract also records the WSL2 VM's `.wslconfig` values (`memory=24GB`, `processors=30`, `swap=8GB`); the Fox host owner writes that file, no apply script does. The `fox-linux` apply ends by comparing what the running VM has with these values and prints a `WARNING` line on a difference (`factory-runner-linux.mjs vm`; sizes beyond 1 GiB); it changes nothing. The blocks need `maxRunning × cpusPerJob <= processors`: a block wholly outside the VM's CPUs makes `taskset` fail, logged as an `exit` of that root.

### Per-job CPU block function diagram

```mermaid
flowchart LR
  contract["FACTORY_RUNNERS fox-linux: cpusPerJob"] --> gen["factory-runner-scaler-config.mjs"]
  gen -->|config JSON| cmd["listenerCommand(): block by pool index"]
  cmd --> start["startListener(): taskset -c block Runner.Listener run --once"]
  start --> job["Runner.Worker and steps inherit the block"]
```

### Per-job CPU block data flow

```mermaid
flowchart LR
  contract[(deployment contract)] -->|cpusPerJob, instances| config[(scaler config)]
  config -->|pool index| range["CPU range first-last"]
  range -->|affinity| listener[listener process] -->|inherited| steps[job steps]
```

### Per-job CPU block state diagram

```mermaid
stateDiagram-v2
  stopped --> pinned: start (cpusPerJob set, its own block)
  stopped --> unpinned: start (no cpusPerJob)
  pinned --> stopped: listener exits, or taskset fails (logged exit)
  unpinned --> stopped: listener exits
```

An unpinned listener started by an older scaler keeps all CPUs until it exits; the host apply recycles idle listeners.

## Short Fox host (`fox-linux`, 2027-01-01)

Rule (Owner: no game detection; remaining resources decide, whoever uses them): **`fox-linux` adds a job only while the Fox Windows host has CPU and memory to spare; running jobs finish.** The Linux scaler sees only the WSL VM, so the Windows scaler (already measuring the host every 30 s as the factory runner) tells it.

- Short: host CPU idle under 10 % (60 s window), or under 12 GiB of Windows memory available. CI's own load counts as used.
- Signal: while short, the Windows scaler touches `/home/factory-runner/fox-host-short` in `Ubuntu-24.04-ci` through `wsl.exe`. A file older than 2 minutes, or none, means not short, so a stopped Windows side gives the seat back by itself. A fresh file fails headroom (gate `host`): nothing further starts, one listener stays wanted. It protects the other users of Fox, withholds only a start, and needs no reset.
- Measurement (2027-01-01 JST, 32 logical CPUs, 61.6 GiB): 6 whole suites at once (VM peak 24.5 vCPU and 16.7 GB, run 53115089768) left at least 18.4 GiB available and used 94-100 % of host CPU for about 2 minutes. 12 GiB is the reserve the Windows pool already keeps and leaves 6.4 GiB under that run's low point. Five pinned jobs hold at most 25 of 32 CPUs, so they alone leave about 22 % idle before Windows' own load: 10 % still lets the sixth job start.
- Limit: listeners already idle when the host turns short may each still take one job (the scaler never signals one, see "No stop signal"). Not measured: 6 `fox-linux` jobs together with busy `windows-native` jobs.

### Yield function diagram

```mermaid
flowchart LR
  load["Windows CPU idle + available memory"] --> short["hostShort()"]
  short -->|true| touch["wsl.exe touch signal"]
  fresh["signalFresh()"] --> gate["decide(): gate host"]
```

### Yield data flow

```mermaid
flowchart LR
  contract[(deployment contract)] -->|hostSignal, yieldFile| config[(scaler configs)]
  host[host CPU idle, free memory] --> win[Windows scaler] -->|mtime| file[(signal file in the distro)] -->|age| linux[fox-linux scaler] --> starts[listener starts]
```

### Yield state diagram

```mermaid
stateDiagram-v2
  normal --> yielding: CPU idle under 10 % or free under 12 GiB (signal fresh)
  yielding --> normal: neither, then the file ages out (2 min)
  yielding --> normal: Windows scaler stopped (file ages out)
```

## Job-end workspace cleanup (linux-workstation)

Why: a slot keeps a job's workspace until the same repository is checked out there again, and `actions/checkout` sets `gc.auto=0`, so packs pile up. On 2026-12-31 Rabbit's root disk fell to 3.5 GB free: 52.6 GB of workspaces, 21.0 GB of it `.git`. After a job ends, its workspace holds only `.git`, or nothing.

Contract: every pool root's `.env` has `ACTIONS_RUNNER_HOOK_JOB_COMPLETED=/usr/local/libexec/dotagents/factory-runner-job-completed.sh` (source `lib/factory/linux-runner-job-completed.sh`, root:root 0755). The runner runs it as `factory-runner`, as the job's last post step (caches are saved first), with `bash --noprofile --norc -e -o pipefail`. A non-zero hook fails the job, so its first lines are `trap 'exit 0' EXIT` and `set +e`; then `PATH=/usr/bin:/bin` (the job's `GITHUB_PATH` entries are inherited). It runs no `git`: hook time is job time (`timeout-minutes`, the cancel timeout), and `gc` cannot drop what refs such as old `refs/remotes/pull/*` still hold. `fox-linux`, Mac and Windows are unchanged.

### Job-end cleanup function diagram

```mermaid
flowchart LR
  apply[linux-factory-runner-instances.sh] -->|installs| file[hook file, root-owned]
  apply -->|one line per pool root| env[.env]
  env --> listener[Runner listener] -->|last post step| hook[job-completed hook] --> ws[(job workspace)]
  file --> hook
```

| Function | Input | Output / state owned | Refusal / failure |
| --- | --- | --- | --- |
| hook | `GITHUB_WORKSPACE` (set by the runner) | `chmod -R u+w` on the workspace directory, then every entry removed except `.git` (symlinks are removed, never followed) | The path does not match `/home/factory-runner/actions-runner[-N]/_work/<repo>/<repo>` or differs from its own realpath: warning, nothing removed. An entry that cannot be removed (files of a non-root container user, owned by a subuid): warning, the rest is removed |
| hook | `.git` | Kept only as a real directory with at most 10 packs and 6700 loose objects; otherwise removed (also `.git/modules` and `.git/lfs`), and the next checkout clones | As above |
| `linux-factory-runner-instances.sh` (workstation only) | contract pool roots | Installs the hook file, then writes the one line into each root's `.env` (others kept, idempotent). Listeners run `--once`, so each reads it at its next start; the existing recycle covers idle ones | A root's `.env` cannot be read or written: the apply stops; rerun completes |

### Job-end cleanup data flow

```mermaid
flowchart LR
  runner -->|GITHUB_WORKSPACE| hook
  ws[(job workspace)] -->|path, pack and loose counts| hook
  hook -->|removes entries| ws
  hook -->|warnings| log[job log]
```

runner -> `GITHUB_WORKSPACE` -> hook -> that directory only. No state of its own. `_tool`, `_actions`, the per-root `home`, the Docker data and other roots' `_work` are never addressed, so the hook does not bound their growth.

### Job-end cleanup state diagram

```mermaid
stateDiagram-v2
  cleared --> full: checkout in a job
  full --> cleared: job ends, hook removes all but a small .git
  full --> partial: hook refuses, removal fails, or worker dies
  partial --> full: next checkout in this slot
```

| From (one workspace) | Event | To |
| --- | --- | --- |
| empty / only `.git` | checkout in a job | full (checkout resets the worktree from `.git`, or clones) |
| full | job ends (success, failure, cancel), `.git` within the limits | only `.git` |
| full | job ends, `.git` over the limits, or no top-level `.git` | empty |
| full | hook refuses, or removal partly fails | full / partial; the next checkout cleans what `factory-runner` owns (subuid files stay, as before this hook) |
| full | worker killed during the hook, or runner or host dies | partial / full, until the next job of that repository in that slot ends |

A checkout into a subdirectory (`path:`) has no top-level `.git`, so it is cloned again each job.

Apply and readback (Rabbit): `bin/linux-factory-runner-instances.sh` as below; then run `bash tests/install/linux-runner-job-completed.sh` on the host (symlink handling with Rabbit's own tools).

Rollback: delete the `ACTIONS_RUNNER_HOOK_JOB_COMPLETED` line from every root's `.env` and stop idle listeners. Keep the hook file until no listener started with the line is alive (a missing hook file fails jobs).

## Scaler unit `/tmp` (linux-workstation)

Why: the Rabbit scaler unit had `PrivateTmp=yes` and `KillMode=process`. Stopping it deleted its private `/tmp` while listeners and jobs lived on in that mount namespace, so every `mkdtemp` failed with ENOENT (kitepon.dev run 52940508870, 2026-12-31). The `/tmp` of a job must outlive the unit, and jobs still must not see the host's `/tmp` (Rabbit is also a desktop).

Contract (`linux-factory-runner-instances.sh`, workstation only; written on every apply, so an installed unit gets it too):

- `/etc/tmpfiles.d/factory-runner-tmp.conf`: `d /var/lib/factory-runner-tmp 0750 root factory-runner -` (no other user can enter), `tmp` and `var-tmp` in it (1777 root:root, age `1d`, four times the default 6 h job timeout), and `tmp/.X11-unix`, `tmp/.ICE-unix` (1777 root:root, no age; `xvfb-run` needs them). `systemd-tmpfiles-clean` removes entries untouched for the age; it bounds entry age, not the bytes written within it. Nothing is removed when a unit stops.
- Drop-in `private-tmp.conf` for `factory-runner-scaler.service` **and** `factory-runner-dockerd.service`: `PrivateTmp=no`, `BindPaths=` the two directories over `/tmp` and `/var/tmp`, `ReadWritePaths=/tmp /var/tmp`. The daemon needs it so that `docker run -v /tmp/x:...` in a job mounts the job's `/tmp`, not the host's.
- Order: with a `Runner.Worker` running, nothing of this is written (exit 3). Idle: write the tmpfiles entry, `systemd-tmpfiles --create`, write the drop-ins, `daemon-reload`, stop the scaler (so nothing starts a new listener), recycle the listeners, wait up to 60 s for every `Runner.Listener` and `Runner.Worker` to exit, restart the daemon if its unit exists, start the scaler. A process still alive after 60 s: the scaler is started anyway, the apply names the PIDs and exits 3.

`fox-linux` has no `PrivateTmp` and is unchanged.

### Scaler tmp function diagram

```mermaid
flowchart LR
  apply[linux-factory-runner-instances.sh] -->|writes| conf[tmpfiles.d entry]
  apply -->|writes| dropin[private-tmp.conf drop-ins]
  conf --> dirs[(factory-runner-tmp)]
  dropin --> unit[scaler unit] --> listeners[listeners and jobs]
  dropin --> daemon[rootless dockerd]
  dirs -->|bound over /tmp and /var/tmp| unit
  dirs -->|bound over /tmp and /var/tmp| daemon
  clean[systemd-tmpfiles-clean] -->|removes entries untouched for 1 day| dirs
```

### Scaler tmp data flow

```mermaid
flowchart LR
  job -->|/tmp, /var/tmp| dirs[(factory-runner-tmp)]
  job -->|docker -v /tmp/x| daemon[rootless dockerd]
  daemon -->|same directories| dirs
  clean[systemd-tmpfiles-clean] -->|expired entries| dirs
```

### Scaler tmp state diagram

```mermaid
stateDiagram-v2
  serving --> stopped: unit stop or crash, jobs keep /tmp
  stopped --> serving: start or Restart=always, same directories
  serving --> serving: restart
  stopped --> stopped: apply fails before start, rerun starts it
```

| From | Event | To |
| --- | --- | --- |
| old unit (`PrivateTmp=yes`) | apply with a `Runner.Worker` running | old unit untouched; exit 3, rerun when idle |
| old unit | apply while idle | listeners recycled, scaler and daemon on the bound directories |
| old unit | apply while idle, a runner process outlives 60 s | new unit running; exit 3 naming the PIDs, which may hold the old `/tmp` |
| new unit | stop, restart, crash | running jobs keep the same `/tmp` |
| new unit | host reboot | directories stay; old entries expire after 1 day |

Rollback: while idle, delete both `private-tmp.conf` drop-ins, `systemctl daemon-reload`, restart the daemon and the scaler and recycle listeners; then the tmpfiles entry and the directory.

## Function diagram

```mermaid
flowchart LR
  contract["FACTORY_RUNNERS (deployment-contract.mjs)"] --> gen["factory-runner-scaler-config.mjs"]
  gen -->|"seat config JSON"| main["runner-scaler.mjs main(): one look per tick or wake"]
  main -->|"roots, CPU, load, memory"| decide["decide(): start one root or nothing"]
  decide -->|"scale-up, reconnect or refresh"| start["startListener(): run --once"]
  start -->|"exit code, seconds"| endOf["listenerEnd(): done, failed or updating"]
  endOf -->|"done: early look"| main
  start -->|"session, one job"| github["GitHub Actions"]
```

| Owner / function | Inputs | Output and state owned | Refusal / failure |
| --- | --- | --- | --- |
| Dotagents, `deployment-contract.mjs:FACTORY_RUNNERS` | Source edit | Seat label, full-CI flag, `jobGiB`, `reserveGiB`, optional `maxLoadPerCpu`, optional `maxRunning` (integer 1..pool), optional `maxIdle` (integer 1..pool), optional `cpusPerJob` (`windows-native`: the job-started hook's `-CpusPerJob` default, equality tested; `fox-linux`: the scaler's per-root block), `wslconfig` (`fox-linux`, record only), instances `{name, root}` | `render-current-docs` refuses empty/duplicate names, labels or instance names, non-positive sizes and a `maxRunning` or `maxIdle` outside 1..pool. |
| Dotagents, `bin/factory-runner-scaler-config.mjs <label> <log>` | Contract | Scaler config JSON `{label, jobGiB, reserveGiB, maxLoadPerCpu?, maxRunning?, maxIdle?, cpusPerJob?, log, instances}` written by the host apply step to a root/admin-owned path | Unknown label: exit 1. |
| Dotagents, `lib/factory/runner-scaler.mjs` (host copy: Rabbit/Mac `/usr/local/libexec/dotagents/factory-runner-scaler.mjs`, Fox `C:\ProgramData\dotagents\factory-tools\runner-scaler.mjs`; admin-owned) | Config path (argv); every 30 s: process table (Listener/Worker per root), `os.cpus()` deltas over >= 60 s, `os.loadavg()[0]` / logical CPUs, available memory, last run per root (newest `_diag` mtime, or the last tick that saw its listener; under 90 s ago on a stopped root = it just left) | Starts one listener (`<root>/bin/Runner.Listener run --once`, PATH from `<root>/.path`, own process group / own hidden console); never stops one; one JSON line per action and per listener exit, and one `hold` line whenever a scale-up, or the reconnect of the root named in `left`, is blocked by a failed headroom check (logged once per change of busy/gate/left). In-memory state only: last seen running per root. | Unregistered root (no `.runner`): never started. Spawn failure: logged, next tick re-decides from the process table. Scaler exit: listeners keep running and are adopted by the next scaler. |
| `decide()` in the same module (pure, unit-tested) | Per root `{registered, running, busy, failed, lastRun}`, `cpuIdle`, `loadPerCpu`, `availGiB`, sizes, `maxLoadPerCpu`, `maxRunning`, `maxIdle`, now | `{action, name, reason, desired, gate, left}` (action = start or none; `left` = the root that left last, under 90 s ago, or null; `gate` = first failed headroom check: `max` (busy already at the cap), `cpu-window`, `cpu-idle`, `load`, `memory`, or null) | See state diagram. |
| Dotagents, `bin/linux-factory-runner-instances.sh` (Rabbit host apply by Sorin) | Contract, kite's `gh` (admin:org), sudo | Pool roots (copied layout + registration, token on stdin; every root's `.path` = the first root's), scaler file + config, `factory-runner-scaler.service` derived from the first runner unit (same hardening; `KillMode=process`, `Nice=10`, `CPUWeight=20`, `Restart=always`), old per-instance units disabled and removed only while idle, idle listeners recycled once before the scaler restart, profile v3 | Any old instance busy: exits 3 before disabling anything; rerun completes. Registration/readback failure stops; nothing registered is removed. |
| Dotagents, `lib/factory/runner-profile.mjs` + `bin/factory-runner-profile.mjs` | `/etc/dotagents/factory-runner-profile.json` (root-owned) | Normalized `{mode, user, label, instances[{name, service, root}]}`; v1 = one instance, v2 = per-instance units (prefix of the pool), v3 = whole pool under `factory-runner-scaler.service` | Foreign identity, trial state, wrong instance list, writable/symlink: refuse. |
| Dotagents, `bin/setup-linux-common.sh:ensure_github_actions_runner` + `verify_runner_rootless_docker` | Profile; `bin/factory-runner-docker.mjs config`; as factory-runner: socket owner and each pool root's `.env` | Every distinct service: User/Group/groups/NNP/capabilities/active (unchanged); then `factory-runner-dockerd.service` active with `User=factory-runner`, the socket is a socket owned by factory-runner, every pool root's `.env` has exactly one expected `DOCKER_HOST` and exactly one `HOME=<root>/home` (distinct per root); at least one pool instance online with the seat label | Any check failing: setup stops (message names `bin/linux-factory-runner-docker.sh`); it never starts, registers, relabels or repairs. Self-exit: run the apply. |
| Dotagents, `lib/factory/runner-docker.mjs` + `bin/factory-runner-docker.mjs` | stdin or none | Constants (service, socket, `DOCKER_HOST`), `config`, the daemon unit text, `set-env <root>` (one `DOCKER_HOST` and one `HOME=<root>/home` line, others kept), `has-env <root>` (exactly those two lines, for that root), `subid-start` (first free id after existing ranges; exit 3 when factory-runner already has 65536) | Unknown command / extra args: exit 2. |
| Dotagents, `bin/linux-factory-runner-docker.sh` (Rabbit host apply by Trina; `--rollback [--purge]`) | Contract, kite with sudo, the pool roots | `LC_ALL=C` for everything it parses (a Japanese Rabbit printed `候補:` for `Candidate:` and the precheck refused all four packages), Engine choice (`docker-ce` / `docker.io`) and package precheck, packages, subuid/subgid, optional AppArmor profile, binfmt F flag, `factory-runner-dockerd.service` (with `--exec-opt native.cgroupdriver=cgroupfs`; the redundant host drop-in `50-cgroupfs.conf` is deleted, other drop-ins stay) + socket, each pool root's `<root>/home` (0700; `.gitconfig`/`.npmrc` copied once) and its `.env` with `DOCKER_HOST` + `HOME=<root>/home`, idle listeners recycled, readback (daemon active, socket owner, `docker info` rootless, binfmt flags, groups, `.env` lines) | A Runner.Worker running at start: exit 3, nothing changed. Extra groups / sudo for factory-runner, neither Engine installed, a needed package without an apt candidate (named, nothing changed), `docker.io` without its launcher, no `.runner` in a root, missing qemu-aarch64 conf, no socket after 60 s, `docker info` not rootless: stop (earlier steps stay; a rerun completes). A Worker appearing before the recycle: exit 3, `.env` already written. The recycle is `pkill -INT -u factory-runner -x Runner.Listener`: exit 1 (none running) is fine, any other status fails the apply (it was masked by a trailing `\|\| true` in #49). |
| Dotagents, `bin/setup-linux-common.sh:ensure_github_actions_runner` | Profile | Every distinct service: User/Group/groups/NNP/capabilities/active; at least one pool instance online with the seat label | Any check failing: setup stops; it never starts, registers or relabels a dedicated instance. |
| Dotagents, `bin/setup-linux-prerequisites-root.sh` (Linux root phase; Rabbit host apply by Trina: `sudo bin/setup-linux-prerequisites-root.sh kite linux`) | target user, variant `linux`/`server`, `VERSION_ID` | Missing apt packages only; for variant `linux` also `xvfb xauth xdotool squashfs-tools desktop-file-utils apparmor` and `libfuse2t64` (`libfuse2` below 24.04) | `server` never gets the GUI packages. apt failure: the root phase stops; a rerun completes. The runner principal and its unit are untouched. |
| Dotagents, `bin/windows-factory-runner-task-entry.ps1` (host `...\factory-tools\native-task-entry.ps1`) | Existing task `\dotagents-factory-runner-dedicated` (factory-runner, Password, Limited) | Registers roots without `.runner` when the elevated script offers the pipe (unchanged), then runs the scaler with a clean environment and waits for it | No registered root: exit 1. |
| Dotagents, `bin/windows-factory-runner-run.ps1` (host `run-dedicated.ps1`) | `-Root -Name -Register`, token on stdin | `config.cmd` for that root (registration only; listeners are started by the scaler) | Token missing: exit non-zero. |
| Dotagents, `bin/windows-factory-runner-job-started.ps1` (host `C:\ProgramData\dotagents\factory-runner\job-started.ps1`) | Job-started hook | Runner.Worker priority BelowNormal and processor affinity = one `-CpusPerJob` (8) block of the logical CPUs, the block overlapping the fewest other Runner.Workers; on ties the least-loaded block by one per-CPU sample at job start (busy % per CPU over 250 ms from `NtQuerySystemInformation` class 8, which needs no rights, summed per block; perf counters such as CIM `Win32_PerfFormattedData_PerfOS_Processor` are denied to the non-admin batch-logon runner account by the Perflib ACL, 2026-11-14); sample failed or incomplete: highest index on ties; chosen under the named mutex `dotagents-factory-runner-cpuset`; both inherited by steps. Hook line: `affinity=0x...` and the chosen block's sampled mean `load=N%` (or `load=unknown`) | Any error: warning, exit 0 (the job then runs unlimited). Fewer logical CPUs than one block: affinity left unchanged. |
| Dotagents, `bin/windows-factory-runner-instances.ps1` (elevated, Owner + Approval Box) | Staged repo files incl. scaler + generated config, token from the admin API broker | New pool roots (layout copy as before), helpers/hook/scaler installed, one task restart while idle, registration over the FirstPipeInstance pipe only when a pool root has no `.runner` (the task entry connects only then; a rerun with every root registered just restarts the task, 2026-11-08 Fox rerun failed after 90 s waiting for a client that never connects), readback | Not elevated, factory account admin, task principal changed, Runner.Worker present: exit without change. Never resets the factory password. |
| Dotagents, `bin/mac-factory-runner-pool.sh <checkout> <factory node>` (root via the Owner-allowed sudo helper) | Contract, registration token on stdin (from kite's `gh` on Rabbit) | Pool roots as factory-runner (layout copy + `config.sh --work _work.noindex`; every root's `.path` = the first root's, so jobs keep `/opt/homebrew/bin`), every root's `.runner` `workFolder` → `_work.noindex` and the old `_work` removed only while that root has no Runner.Worker, scaler + config, LaunchDaemon `com.kitepon.factory-runner-scaler` (UserName factory-runner, ProcessType Interactive as before, `Umask` 18 = 022, `Nice` 10, `AbandonProcessGroup`), old per-runner plist booted out and kept as `.plist.disabled` only while idle; once swapped, a rerun only restarts the scaler (listeners are adopted, so no idle wait) and stops idle listeners so they restart under the new umask | Busy Worker while the old plist still exists: exit 3 before unloading. A Worker running at the end: listeners are not recycled, exit 3 (rerun when idle). The listener stop is `pkill -INT -u factory-runner -x Runner.Listener` (signal first: BSD `pkill` rejects `-u user -INT`; exit 1 = nothing to stop; any other status fails the apply, 2026-11-22: the old order was hidden by a trailing `\|\| true` and nothing was recycled). After `bootout` the apply waits (30 s at most) until `launchctl print` no longer finds the label and tries `bootstrap` up to 5 times (the first apply of 52d949d0 ended rc=5 right after bootout; cause not proven), then fails loudly. Busy root: its old `_work` is kept and reported; a rerun removes it. Token missing for an unregistered root: exit 1. |
| Dotagents, `lib/factory/mac-orphan-reaper.sh` (host copy `/usr/local/libexec/dotagents/factory-runner-reap-orphans.sh`, root:wheel 0755; Mac job-started and job-completed hook, set in the scaler plist; acts only as `factory-runner`) | Own user's process table; optional pgid argv (tests) | Shuts down booted simulators (10 s bound) and reaps orphaned (ppid=1) processes; one line in `$HOME/factory-runner-reaper.log` when it did something. No persisted state. See "Mac job leftovers". | Always exit 0: a hook failure never fails a job; survivors are retried by the next hook. |
| Product repo workflows | `runs-on: [self-hosted, factory, <label>]` | Their own tests | Fixed ports / global paths that collide between concurrent jobs are product defects (reported to Shiratsuru, not repaired here). |

## State diagram (one pool instance, as seen by the scaler)

| State | Event | Next state | Note |
| --- | --- | --- | --- |
| unregistered | host apply registers the root | stopped | Only the admin step registers. |
| stopped | `running < desired`. Start order: roots whose last listener failed within 1 h go last; then roots with `lastRun` older than 7 days, oldest first; then roots that left less than 90 s ago, latest first; then least-recent `lastRun` | idle | start (`scale-up`). A failed root is still started when no other root is stopped, so this cannot lock a seat |
| stopped, left less than 90 s ago, not failed | headroom AND `running < cap` AND (no `maxIdle`, or `idle < maxIdle`) | idle | start (`reconnect`) of the root that left last, not of the first in the start order, also when another listener is idle: see "Reconnect after a job" |
| stopped | headroom AND `running < cap` AND `running - busy <= 1` AND `lastRun` older than 7 days | idle | refresh: GitHub deletes self-hosted runners offline > 14 days. New roots (no `_diag`) refresh first. The extra listener stays until it has run one job |
| idle | Runner.Worker appears | busy | |
| busy | job ends | stopped | the listener runs with `--once`: it takes one job, deletes its session and exits by itself |
| any | listener exits with code 0 after living at least 10 s (it ran a job) | stopped | early look: wakes the one loop. Never two looks at a time; an exit during a look causes exactly one more look after it |
| any | listener exits sooner or with another code (not 3 or 4), or the spawn fails | stopped (failed) | no early look and no reconnect, the next tick decides |
| idle / busy | listener exits with code 3 or 4 (self-update) | updating | the runner's script swaps `bin/` after the exit and does not restart the listener; this root is not started for 60 s, other roots may be |
| updating | 60 s passed | stopped | |
| idle, started without `--once` | host apply, no Runner.Worker | stopped | recycled once by the apply (Linux, Mac: SIGINT; Windows: ended with the task) |
| idle | `running > desired` (headroom gone, or a refresh extra) | idle | no stop. The scaler never signals a listener: see "No stop signal" |

`busy` = roots with a Runner.Worker. `headroom` = CPU idle >= 30 % (60 s window complete) AND (no `maxLoadPerCpu`, or 1-minute load average / logical CPUs <= `maxLoadPerCpu`) AND available memory >= `(idle + 1) * jobGiB + reserveGiB`, `idle = running - busy` (every idle listener may take a job at any time). `cap = min(registered, maxRunning ?? registered)`; on `fox-linux` a fresh host signal also fails headroom (gate `host`; see "Short Fox host"); `desired = clamp(busy + (headroom ? 1 : 0), 1, cap)`; busy >= cap fails headroom with gate `max` (logged as a hold). One action per tick. Guards (named protection): a busy listener is never stopped (running job = data loss); at least one listener is wanted (Owner minimum); between a job's end and the next connection a seat can have none for some seconds, and jobs wait in GitHub's queue; the cap only withholds a start (protects the running jobs' CPU, the 2026-11-13 Mac and 2026-11-14 Fox failures) and frees by itself when the job ends. All leave by themselves: the job ends, or more load arrives.

### No stop signal (2026-12-30)

Rule (Shiratsuru): **the scaler never stops a listener; every listener is started with `run --once` and leaves after its own job.** Cause: BellTeam run 52690997709, `bundled-swap` on `factory-linux-fox-u2`. The listener acknowledged the job at 06:03:34Z and logged `Running job` at 06:03:37Z; the scaler, seeing no `Runner.Worker` yet, sent the scale-down SIGINT at 06:03:37.136Z. SIGINT cancels an accepted job, no Worker ever started, and GitHub failed the job ten minutes later with `lost communication`. An accepted job is invisible in the process table for 2-3 s, and the runner has no "stop unless you have a job" command, so any idle check followed by a signal keeps this race.

- The number of listeners grows only by `scale-up` (`desired <= busy + 1`) and `refresh`; `reconnect` only puts back one that just left. After a peak several can be idle, at most `cap`; on a seat with `maxIdle` a reconnect never makes more than `maxIdle` (a refresh extra aside). It shrinks when a job ends without headroom, or with `maxIdle` listeners already idle.
- Cost: idle listeners are not withdrawn when headroom goes away, so up to `cap` jobs (`windows-native`: one, plus a refresh extra) can start without a new check. Memory is checked when a listener starts, not when it takes a job. `maxRunning` stays the hard limit; after lowering it, extra listeners leave after their next job.
- Cost: every replacement needs headroom. With CPU idle under 30 % each job that ends lowers the parallelism, down to one, until headroom is back; queue times on Rabbit and Fox can grow under load.
- Cost: after each job the next listener needs a few seconds to connect; up to one tick (30 s) more for a listener adopted from an earlier scaler.
- The same roots are used again and again; a stopped root gets its turn after 7 days (first in the start order, or `refresh`). A seat can lose a registration only if it gets fewer jobs in the 7 days after that than it has stale roots; the host apply registers it again.
- The scaler logs one `exit` line per listener it started (`name`, `code`, `seconds`): repeated short exits show a dropped `--once`, a deleted registration or broken files.
- `--once` prints a deprecation notice in favour of `--ephemeral`, which needs a new registration token per job; the scaler holds no token. If a runner release drops `--once`, listeners end at once (short `exit` lines): keep the installed runner version until this is redesigned.
- Host applies still signal idle listeners while installing (`pkill -INT`); that keeps the residual risk named under "Order per host".

### Reconnect after a job (2026-12-31)

Rule: **a root whose listener has just left is started again at once while the host has headroom, even when another listener is idle; on `windows-native` only when no other listener is idle.** Cause (Enikk, chart `ci-lost-job-assignment-20261231/t1`): for up to about 75 s after a listener deleted its session, GitHub still assigns new jobs to that runner. The idle listeners do not get such a job; GitHub assigns it again after about 77 s (152 s after two misses) and cancels it after several misses (run 52922928426). A job that `needs:` another one is created in the second its parent's listener leaves, so it is hit most.

Evidence, Rabbit, 2026-12-28 to 12-31, GitHub incident excluded; "lost" = started 76-79, 151-155 or 226-232 s after creation, compared with jobs started within 8 s:

| When the job was created | Lost |
| --- | --- |
| no runner had left in the last 75 s (or in the next second) | 4 of 712 |
| at least one had, and stayed away 10 s or more after the job was created | 100 of 291 |
| the last one left 75-100 s before, a listener was idle | 0 of 26 |
| at least one had left, and every one of them was back or came back within 10 s (since `--once`) | 0 of 6 |

When a root that had left connected again, the waiting job reached it 0-1 s after its new session although another listener was idle (12-30 11:48:11Z, 12-31 04:29:27Z, 07:34:34Z). Before this rule the scaler answered 268 listener exits with nothing (189), another root (59, five more were held) or the same root (15).

- `windows-native` has `maxIdle: 1` (Shiratsuru, 2026-12-31): Fox's Windows memory is shared with the Owner's own work (ComfyUI alone held about 45 GB on 2026-11-08, and CI jobs then failed on timeouts), so several idle listeners could all take jobs after that work has filled the memory. The lost assignments that remain there, when a listener leaves while another is idle, are accepted.
- `fox-linux` has no `maxIdle`: a second listener beside an idle one needs (1 + 1) * 3 + 2 = 8 GiB available, which the 24 GB VM can have, so it follows the general rule up to `maxRunning`.
- Left over: a listener that ends without headroom is not put back until headroom returns (30 of 5487 logged samples on Rabbit had CPU idle under 30 %), a self-update holds its root for 60 s, and 4 losses had no departure before them (not explained). A lost job then waits for GitHub's next assignment as before.
- Not chosen: `--ephemeral` / JIT runners (GitHub forgets the runner at once, but each job needs a registration made with an organisation admin credential, which the jobs' own user must not hold); listeners that never leave (no loss, but the number of listeners would no longer follow the load).

Available memory: Linux `os.freemem()` (MemAvailable), Windows `os.freemem()` (available physical), macOS `kern.memorystatus_level` (the system's memory-free percentage, as `memory_pressure` prints) × physical memory; `vm_stat` free + inactive pages miss compressible memory (2026-11-08 14:1x JST, one Lattice job running: 5 GiB by pages vs 42 % = 10 GiB free, 5 GiB swap in use).

## Mac job leftovers

The runner kills only a step's shell, so job descendants survive. Selection, within processes of factory-runner minus the hook and its ancestors, never `Runner.Listener` / `Runner.Worker` / the scaler: ppid=1 roots in the listener's process group, plus, while no other Worker runs, detached `launchd_sim`, `tmux` and `/bin/sh -i` roots (own process groups) and ppid=1 processes whose group leader no longer exists (leftovers of an earlier `--once` listener, which had its own group; launchd agents lead their own group and stay), plus all their descendants. TERM + CONT, 3 s, KILL.

The script acts only when run as `factory-runner`; as any other user it exits 0 without signalling anything or calling `simctl` (named protection: wrong-target kill of that user's `tmux` server and simulators; self-exit: one-shot, no state). Incident 2026-12-24 17:44 JST: a manual readback run as the host owner killed their shared `tmux` server (4 agent seats) and shut down their simulator.

| State | Event | Next |
| --- | --- | --- |
| started by a user other than factory-runner | any | exit 0, nothing touched |
| orphan in the listener's group | job-started / job-completed hook | gone |
| detached leftover or booted simulator, no other Worker | hook | gone |
| detached leftover, another Worker outside the hook's group | hook | deferred (it may be that job's live process); own-group orphans still reaped |
| deferred leftover | a later hook with no other Worker | gone |

The detached rules assume one job at a time (Mac `maxRunning: 1`).

## Data flow

```mermaid
flowchart LR
  config["host config JSON"] --> look["one look"]
  os["process table, CPU times, load, memory"] --> look
  diag["<root>/_diag mtime = lastRun"] --> look
  look -->|"root to start"| listener["Runner.Listener of that root"]
  listener -->|"exit: failed / updating / lastRun"| look
  look -->|"start, hold, exit, error lines"| log["scaler log"]
  listener <-->|"session, job"| github["GitHub Actions"]
```

| Stage | Producer → consumer | Transform / state | Failure behavior |
| --- | --- | --- | --- |
| Contract | `FACTORY_RUNNERS` → `factory-current-state.md`, profile parser, scaler config generator, apply scripts, tests | names/roots/sizes | Tests compare the PowerShell maps with the contract. |
| Config | generator → admin-owned JSON next to the scaler | label, sizes, `maxRunning`, `maxIdle`, log path, instances | Scaler refuses a config without instances. |
| Load sample | OS → scaler | CPU idle fraction (>= 60 s window), 1-minute load average per logical CPU, available GiB, process table (`ps -A -o pid=,args=`; Windows CIM `Win32_Process` ExecutablePath) mapped to roots by path prefix | Sample failure: tick skipped. |
| Decision | `decide()` → action | start one root | none |
| Action log | scaler → `<log>` | `{at, action, name, reason, busy, running, desired, gate, cpuIdle, loadPerCpu, availGiB}`; action `hold` = scale-up blocked by `gate` | Write failure ignored (logged to stderr). |
| Registration | Rabbit `gh` / Fox admin broker pipe / Rabbit `gh` → ssh → Mac sudo stdin → `config.*` as factory-runner | token never on disk, argv or log | same as before |
| Docker env and HOME | apply → each pool root's `.env` → Listener (read at start) → job process environment | `DOCKER_HOST=unix:///run/factory-runner-docker/docker.sock` and `HOME=<root>/home` (non-secret) | A listener not restarted since the apply has the old environment (no `DOCKER_HOST`, shared HOME); the apply recycles idle ones and reports exit 3 if a Worker runs. |
| Docker socket | `factory-runner-dockerd.service` (rootless dockerd in its user namespace) → `/run/factory-runner-docker/docker.sock` (0700 directory, factory-runner) → job's `docker` / `buildx` client | Images, build cache and containers under factory-runner's home; subuid/subgid range maps container ids | Daemon down: jobs fail with a connection error; `Restart=on-failure` and the setup check name it. |
| arm64 emulation | host `systemd-binfmt` → kernel `binfmt_misc` `qemu-aarch64` (flags contain F) → processes of arm64 images in the daemon's namespace | Interpreter fixed at registration | Missing registration: arm64 `RUN` steps fail with `exec format error`; the apply readback and setup do not pass it silently (the apply stops). |

## Deployment, admission and rollback

Order per host: (1) register the new pool roots while the existing listeners keep working; (2) install scaler + config; (3) swap the supervisor (old units/plist/task children) only when no Runner.Worker exists. Running jobs are never cancelled. A job assigned in the seconds between the idle check and a stop is the residual risk in Shiratsuru's requeue contract.

- Rabbit (Sorin): `PATH="$HOME/.local/bin:$PATH" bin/linux-factory-runner-instances.sh` as kite from the merged checkout. Rollback: stop/disable the scaler unit while idle, restore the per-instance units for u/u2 from git history (bf8600f), profile v2.
- Rabbit per-root HOME (Trina, o6c; idle preferred): from the merged checkout as kite, rerun `PATH="$HOME/.local/bin:$PATH" bin/linux-factory-runner-docker.sh` (idempotent). It creates `<root>/home` (0700) for every pool root, copies `.gitconfig`/`.npmrc` once, rewrites each `.env` (one `DOCKER_HOST`, one `HOME=<root>/home`), lists the other dotfiles of `/home/factory-runner` it did not copy, and stops idle listeners so the scaler restarts them with the new environment; exit 3 = a Worker kept the recycle pending, rerun when idle (a listener started before the apply keeps the shared HOME until it restarts). Readback: `sudo -u factory-runner grep -H '^HOME=' /home/factory-runner/actions-runner*/.env` shows five different paths; `stat -c '%U %a %n' /home/factory-runner/actions-runner*/home` is `factory-runner 700` for each; in two concurrent jobs on `[self-hosted, factory, linux-workstation]` `echo $HOME` differs (and `docker info` still works, `systemctl show factory-runner-dockerd.service -p Environment` still has `HOME=/home/factory-runner`); `docker buildx build` of a tiny image works. Rollback: `bin/linux-factory-runner-docker.sh --rollback` also strips the HOME lines (it removes the daemon too, so if only HOME must go: delete the `HOME=` line from each root's `.env` and stop idle listeners; `--rollback --purge` deletes the per-root HOMEs), then revert the dotagents PR so the setup check stops expecting per-root HOMEs.
- Rabbit rootless Docker (Trina, after the dotagents PR is merged; idle only): from the merged checkout as kite, `PATH="$HOME/.local/bin:$PATH" bin/linux-factory-runner-docker.sh`. Before: the Engine stays as installed (`docker-ce` or `docker.io`; the apply names any missing package and stops before any change, e.g. `rootlesskit` / `docker-buildx` / `qemu-user-binfmt` when Ubuntu's archive lacks one); the scaler unit must still show `NoNewPrivileges=yes`. Exit 3 means a Worker is running: rerun when idle. Readback to return (a Worker-less moment, as factory-runner and then in a job): `systemctl is-active factory-runner-dockerd.service`; `sudo -u factory-runner stat -c '%U %F' /run/factory-runner-docker/docker.sock` → `factory-runner socket`; in a job on `[self-hosted, factory, linux-workstation]`: `echo "$DOCKER_HOST"`, `docker info --format '{{json .SecurityOptions}}'` contains `name=rootless`, `docker run --rm --platform linux/arm64 alpine uname -m` prints `aarch64`, and a tiny `docker buildx build --platform linux/amd64,linux/arm64` (docker-container builder, `--output type=cacheonly`) succeeds; `id -nG factory-runner` is `factory-runner`; `systemctl show factory-runner-scaler.service -p NoNewPrivileges -p CapabilityBoundingSet` is `yes` and empty. Rollback: `bin/linux-factory-runner-docker.sh --rollback` (idle; stops and removes the unit and its whole `.service.d` drop-in directory, the marked AppArmor profile and binfmt file, strips every `DOCKER_HOST`, recycles listeners; packages and subuid ranges stay; `--purge` also deletes factory-runner's Docker data), then revert the dotagents PR so the setup check no longer expects the daemon.
- Rabbit: replace the 2026-11-22 cgroupfs drop-in by the generated unit (Trina, idle only, after the PR that added the option to the unit is merged): from the merged checkout as kite, `PATH="$HOME/.local/bin:$PATH" bin/linux-factory-runner-docker.sh`. The apply deletes `/etc/systemd/system/factory-runner-dockerd.service.d/50-cgroupfs.conf` (and the directory if empty), rewrites the unit with `--exec-opt native.cgroupdriver=cgroupfs`, runs `daemon-reload` and restarts the daemon, so no manual drop-in step remains. Readback: `systemctl cat factory-runner-dockerd.service` shows one `ExecStart` with the option and no drop-in; `docker info --format '{{.CgroupDriver}}'` as factory-runner prints `none` (the option is accepted, but without a systemd user session the rootless daemon falls back to no cgroup driver at all; Trina's readback of 06b04e19, 2026-11-22 — the same outcome as the accepted "no per-container limits"); `docker run --rm --platform linux/arm64 alpine uname -m` prints `aarch64`. Rollback: restore the drop-in by hand (`ExecStart=` reset plus the same line) or run `--rollback`.
- Rabbit GUI packages (Trina, o5b; any time, no listener change): from the merged checkout as kite, `sudo bin/setup-linux-prerequisites-root.sh kite linux` (idempotent; it re-asserts the existing cron/docker/sudoers/ssh settings), or equivalently `sudo apt-get install -y xvfb xauth xdotool squashfs-tools desktop-file-utils apparmor libfuse2t64`. Readback: `dpkg -l xvfb xauth xdotool squashfs-tools desktop-file-utils apparmor libfuse2t64` all `ii`; `command -v xvfb-run`; in a job on `[self-hosted, factory, linux-workstation]` `xvfb-run -a true` exits 0; `systemctl show factory-runner-scaler.service -p NoNewPrivileges` stays `yes`. Rollback: `sudo apt-get remove xvfb xauth xdotool squashfs-tools desktop-file-utils` (leave `apparmor`, `libfuse2t64`: system packages) and revert the PR.
- Mac umask (Trina, o5b; idle preferred): `bin/mac-factory-runner-pool.sh` as before (token on stdin only for an unregistered root). It rewrites the plist (`Umask` 18), restarts the scaler, stops idle listeners; exit 3 means a Worker kept the recycle pending, rerun when idle. Readback: `plutil -p /Library/LaunchDaemons/com.kitepon.factory-runner-scaler.plist | grep -i umask` shows 18; in a job on `[self-hosted, factory, macos-native]` `umask` prints `0022` and `mkdir x && stat -f %Lp x` prints 755; `stat -f %Lp /Users/factory-runner/actions-runner*` still 700. Rollback: set `Umask` back to 63 in the script (revert the PR), rerun the apply.
- Fox (Owner + Approval Box): `windows-factory-runner-instances.ps1 -Mode Apply`. Rollback: restore the previous entry/run/hook (SHA-256 printed by `-Mode Inspect`), restart the task while idle.
- Mac (Trina, CI host apply; root through the mediated sudo): `bin/mac-factory-runner-pool.sh` with the token on stdin. It also installs the orphan reaper and its two hook entries; idle listeners are restarted so they see them. Rollback: unload the scaler plist while idle, reload the old plist (kept as `.disabled`).
- Acceptance: per host, from the scaler log under natural load, one scale-up past 1 and no stop signal. On Rabbit also: of about 30 natural jobs created within 75 s after a listener left, none is lost (before: 100 of 291; "lost" as in "Reconnect after a job"). Seats with accepted losses (`windows-native`, `fox-linux`) are left out of that count. No manual CI dispatch.

## Verification

- `tests/factory-reporter/runner-scaler.test.mjs`: `decide()` (scale up, headroom gates incl. the load gate and its `gate` name, max, `maxRunning` cap, minimum 1, no stop action, start order, failed roots last, refresh, reconnect), listener end, loop wake, sampling parsers, config generator.
- `tests/install/runner-profile.test.mjs`: v1/v2/v3 parse; partial/foreign refused.
- `tests/install/linux-runner-registration.sh`: setup checks every service and needs one instance online.
- `tests/install/runner-docker.test.mjs`: `set-env` (one `DOCKER_HOST`, others kept, idempotent), `has-env` (missing/wrong/shared/duplicate refused), distinct HOMEs for every contract root and bad roots refused, the socket path and unit text (own runtime dir, no `NoNewPrivileges`, no group), subuid allocation (after existing ranges, existing range left alone), CLI refusals. `tests/install/linux-runner-registration.sh` also covers the setup check: daemon stopped, socket owned by another user or not a socket, one root without `DOCKER_HOST`, a root with no HOME or the shared one.
- `tests/install/mac-runner-apply.sh`: stubs enforce BSD `pkill` argument order and check the recycle (no match ok, real error fails, nothing stopped while a Worker runs) and the bootstrap wait/retry/fail-loud path; it fails on the pre-fix script.
- `tests/install/linux-prerequisite-packages.sh`: variant `linux` installs the GUI packages (libfuse2t64 on 24.04, libfuse2 on 22.04), `server` never; `tests/install/mac-runner-umask.sh`: the plist has `Umask` 18, pool roots are still created under `umask 077`, listeners are stopped only after a no-Worker check.
- `tests/factory-reporter/windows-runner-instances.test.mjs` / `windows-runner-job-started-hook.test.mjs`: maps equal the contract; hook sets priority and picks the least-overlapping CPU block (children see `availableParallelism()` = block size); block selection with fake samples (overlap wins over load, tie → least loaded, no sample → highest index); the live sample is numeric for every CPU under the CI runner's own account.
- `tests/install/mac-orphan-reaper.sh`: with a stub process table, the reaper selects orphans and detached leftovers, spares the adopted listener, its job and system agents, and defers detached ones while another Worker runs; the apply installs it and sets both hooks.
- `tests/docs/current-docs.test.mjs`: pool rendering.
- `tests/install/linux-runner-job-completed.sh`: the hook under the runner's command line (keeps only `.git`, drops an over-limit or symlinked `.git`, refuses other paths, never follows a symlink, exit 0 on a failed removal) and the `.env` wiring.
- `tests/install/linux-runner-scaler-tmp.sh`: the workstation swap order, nothing written while a job runs, a surviving runner process reported, `fox-linux` untouched.
- Apply scripts are linted/parsed in CI and run only on the hosts; their effect is proven by readback and the scaler log.

### Unconfirmed until the first apply

Settled by Trina's d2 install on Rabbit (Ubuntu 26.04, `docker.io` 29.1.3, 2026-11-22 18:35 JST, `9b9daa60`): Ubuntu's `rootlesskit` and `slirp4netns` run the `docker.io` launcher; rootless `docker run` for amd64 and arm64 and a multi-arch `buildx` build work as `factory-runner` (with the cgroupfs driver above). Still not provable from a CI runner: what other Ubuntu releases or Engines need (AppArmor profile, binfmt F source), which only each host's first readback shows. Image and build-cache growth under `/home/factory-runner/.local/share/docker` has no pruning here (a follow-up if disk fills; `--purge` clears it).
