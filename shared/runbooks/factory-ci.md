# Factory CI

所有: dotagents所有・工場runnerと製品CI接続のL2正典。

製品所有CIの不変判断は[ADR 0136](../../docs/adr/0136-document-ci-ownership-and-base-relative-immutability.md)が正。

dotagents自身の現文書検査は、ADR 0136のclosed current集合・基準commit相対の履歴保護を実装していない。比較baseは変更分類のoutputまでで、後段rendererへ渡らず、`--base-ref`も未対応である。`make lint-current-docs`成功を履歴不変性の合格にしない。[現sourceとの対応と未解消差](../../docs/feature-map/ci-distribution.md)を参照する。ADRの要件を撤回する記述ではない。

## 責任境界

- 各製品repo: workflow全体、起動条件、対応OSと要求label、依存導入、試験command、文書検査、並列度、timeout、release gateと合否。製品CIをdotagentsのworkflowへ委譲せず、このrunbookへ製品workflowの内部を複製しない。
- dotagents: 共通self-hosted runner、`factory`とhost label、runner groupのrepo access、capacity、標準toolchain、host障害と横断結果。
- 製品が現行に無いlabelを要求して割り当たらない時は、製品repoのworkflowを現行labelへ直す。現行labelなのにrunnerが見えない・割り当たらない・queuedのまま進まない・標準toolchainが無い時は、dotagentsで直す。
- workflowが開始した後のコード、fixture、依存、試験、文書、release gateの失敗は製品repoで直す。

## 製品CIの合否

- 各製品は変更内容と自身の依存関係から必要な検査を選び、選択理由と結果を自身のCIで機械判定する。分類不能・差分取得失敗・未知の入力には、製品が定めた広い検査か明示失敗だけを許す。
- 条件付きjobを持つ製品は、変更分類の成功、選択したjobの成功、選択しなかったjobの明示skipが揃った時だけ最終gateを成功にする。選択したjobのskip・cancel・timeout・結果欠落は失敗にする。
- マージを防ぐ検査はマージ前に完了する検査に置き、遅れて見つけてよい健康診断だけを定期実行に置く。
- CIの目的には、欠陥検出と同じ重みで所有者の待ち時間と費用を含める。検査を増やす・減らす判断は両方を実測で比べてから行い、重いjobやrequired checkを足すのは既存検査が防げない欠陥を同じ変更で示せる時だけ。
- push・pull requestは変更に関係する検査を、影響する全対応OSで行う。所要時間だけを理由に対応OSを外さない。版番号だけの変更は版の整合性と配布物の確認を1環境で行う。
- releaseの公開jobは、同じcommitの他eventのCI結果を前提にしない。tagが公開の決定で、gateは既定ブランチの祖先確認と配布物の検査だけ。

## 工場runner

- 現役runner名とhost labelの対応は[工場の現行状態](../../docs/factory-current-state.md)が正。通常のfull CIは、そこで`full CI`としたrunnerだけを使い、main-server runnerは運用workflow専用にする。
- main-server runnerは停止している（サービスを止めて無効にした状態）。Linuxの工場setupは、`server` profileではrunnerを登録・起動せず、`linux` profileからもmain-server runnerのlabelとonlineを確かめない。
- 旧WSL2 runnerと`wsl2` labelは退役済み（FoxのWSL2 distroで動く`fox-linux`は別の席）。Organizationへ再登録せず、workflowの実行対象にも戻さない。Windows CIは`windows-native` runnerだけを使い、PowerShell 7とGit for Windowsで閉じる。
- `windows-native`席は所有者が対話で使うPCである。runnerのjob開始hook（`bin/windows-factory-runner-job-started.ps1`）で、jobのprocessを優先度`BelowNormal`で動かす。CPUの割り当ては無く、同時に動くjobの数は各hostのscalerが実負荷から決める（[runner capacity](../../docs/feature-map/runner-capacity.md)）。製品は並列数を`os.availableParallelism()`から決め、論理CPUの総数を固定値や`NUMBER_OF_PROCESSORS`から取らない。hookは端末の`C:\ProgramData\dotagents\factory-runner\job-started.ps1`へ管理者とSYSTEMだけが書ける形で置き、runnerの`.env`の`ACTIONS_RUNNER_HOOK_JOB_STARTED`で指す。hookの失敗はjobを落とさず、jobの注記に出る。
- 現repoのjob開始hookは、busy markerを読まず、job開始を待たない。`BusyMarkerPath`等は既callerとの互換用に受け取るだけで、`FACTORY_RUNNER_BUSY_MARKER`に値が残っていても待機しない。dedicated relayもcapacity hookへ空のmarker引数を渡す。markerの作成・削除は行わない。この説明は現sourceの契約であり、各Hostに導入済みのhook版を確認した結果ではない。
- Mac standard Node (`macos-native`): products get Node only from the factory host copy `/usr/local/libexec/dotagents/factory-node-runtime.sh <version> <sha256>` (root:wheel 0755; source `lib/factory/mac-node-runtime.sh`). It selects or builds a verified generation under `/Users/Shared/factory-node/v<version>-<sha16>/gN`, owned by the runner principal, prints an identity receipt (execPath, version, full SHA, UID, mode, marker) and writes `directory=`/`node=` to `GITHUB_OUTPUT`. Only pinned version+SHA pairs are served; adding a pin is a dotagents change. Products do not install Node under the runner home and do not delete generations. The ESET LAN rule targets the exact receipt `execPath`. Contract, states, deployment and rollback: [Mac factory Node runtime](../../docs/feature-map/mac-node-runtime.md).
- Docker on Rabbit (`linux-workstation`): jobs that need Docker use the rootless daemon owned by `factory-runner` (`DOCKER_HOST` in every pool root's `.env`, socket `/run/factory-runner-docker/docker.sock`; `linux/arm64` builds use the host qemu binfmt with the F flag, so `docker/setup-qemu-action` is not needed). `factory-runner` is never added to the `docker` group, and `/var/run/docker.sock` is not available to jobs. Product workflows own their Docker steps; the host side, rollback and readback: [Factory runner capacity](../../docs/feature-map/runner-capacity.md).
- Parallel instances: Rabbit and Fox each run several runner instances under the same host label and the same dedicated non-admin principal, each on a disjoint CPU set (Rabbit via systemd `CPUAffinity=`, Fox via the job-started hook). Instance names, roots and sets are owned by `FACTORY_RUNNERS[].instances`; concurrent jobs of one product may share a host, so fixed ports and global paths are product defects. Functions, data flow, deployment and rollback: [Factory runner capacity](../../docs/feature-map/runner-capacity.md).
- runnerは個人用PATHや対話sessionを前提にしない。runnerやtoolchainの障害を別環境への迂回で隠さない。
- OS再導入で同名runnerを置き換える時は、旧登録を削除してから現行hostを同じ正規名で登録する。登録tokenと確認codeを文書・log・shell履歴へ残さない。
- dotagentsの`.github/workflows/factory-full-ci.yml`はdotagents自身のCIと参照実装だけに使い、製品repoから参照しない。
