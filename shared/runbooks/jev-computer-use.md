# JevによるComputer Use

所有: dotagents所有・Computer Use接続のL2正典。

ブラウザ操作はjev-ultrafastのJev実行ループ、デスクトップ操作はagent-desktopの公式SkillとCLIを、上流の標準構成のまま使う。上流がjev-desktopを削除したため（2026-12-09、`6c62073e`）、デスクトップのJevループは無い。自作のcodex-jev・jev-useは使わない。

## 製品の正本

- ブラウザ: [jev-ultrafast README](https://github.com/browser-use/jev-ultrafast)。接続は同梱依存のBrowser Harnessライブラリが所有する。Browser HarnessのCLIは廃止した（SEC-363、ブラウザ操作は`browser-ops-relay`）。上流の導入手順に従って入れ直さない。
- デスクトップ: `agent-desktop`本体の公開コマンドは[上流README](https://github.com/vercel-labs/agent-desktop)が正。Skillは[固定版](../../docs/feature-map/third-party-skills.md)を`~/.agents/skills/agent-desktop`へ配る。

## 一撃展開と更新

- 工場の標準セットアップと定期更新が、jev-ultrafastの上流Git mainとuv lock、agent-desktopのnpm latestを呼び、agent-desktopのSkillは監査済みの固定commitだけを配る（`~/Developer/agent-desktop`は取得も削除もしない）。Jev内部の依存版は上流lockに従う。同期後にvenvの`browser-harness telemetry disable`で利用状況の送信を止める。過去に導入した`browser-harness`のuv toolは削除する（[setup](../../docs/feature-map/setup.md)）。agent-desktopはMacだけに入れ、他OSはunsupportedとして報告する。
- オーナーが特定端末のfork導入を明示した場合は、その端末の`~/.config/dotagents/<製品ID>-fork.json`にGitHubの`repository`と40桁の`revision`を置く。jev-ultrafastは公式originのcheckoutで指定revisionを取得し、`uv sync --locked`で導入する。agent-desktopは公式npm版を外してCargoで指定revisionを導入する。指定forkを維持する間は上流mainをpullしない。指定に不備や導入失敗があれば停止する。
- 定期更新は、jev-ultrafastについては上流PRのマージと修正commitの公式mainへの包含を確認してから公式版へ戻す。agent-desktopは、対象の上流PRのマージ、修正を含む公式release、package registryの同版配布を確認してから戻す。確認不能ならforkを維持して更新失敗を明示し、条件が未成立ならforkを維持する。公式版の導入と公開version・revision確認が済んでから端末別指定を削除する。
- 導入結果は選択したpackage managerの終了結果で決め、定期報告は公開versionを読む。定期診断でGUIを起動しないので、versionが取れてもGUI操作は未検証として記録する。
- 上流は本体・操作・OS対応・製品設定を、dotagentsは公式入口の呼出し・工場キーの配布・結果の記録を所有する。上流の不具合を工場のpatchやwrapperで補修しない。
- 上流のコードや原文のSkillをdotagentsへ複製・改変せず（固定版はcommitとhashだけを持つ）、独自のwrapper・工程管理・判断や確認のAPIを作らない。観測・選択・操作の繰り返しは上流のJevループへ渡す。

## 工場が渡すもの

- TypeSafeキーは`~/.config/dotagents/credentials/typesafe/api.env`を、Nodeかuvの`--env-file`で読ませる。値を`op://`参照にした配置では`op run --env-file`で子の環境へだけ渡す。キー値を引数・ログ・Gitへ出さない。
- ブラウザの文字生成に使う別モデルのキーは、上流の`.env.example`に従って製品の`.env`へ置く。
- 対象hostへの導入や権限が未確認なら、その不足を確かめる。別の操作経路へ無言で切り替えない。
